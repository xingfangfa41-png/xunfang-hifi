import { resolveDevice } from "./device-match.js";
import { describeDevice, pickUsb, usbHint, supportsUsbPicker } from './device-names.js';
import { Catalog } from "./catalog.js";
import { AudioEngine } from "./audio-engine.js";
import { FREQ_AXIS, ResponseChart } from "./response-chart.js";
import {
  FILTER_TYPES, MAX_BANDS, TONES, WAVELET_HZ, clamp, effectivePreamp, filtersFor, newProfile,
  normalizeBand, parseApo, responseCurve, toApo, toWavelet, validateProfile,
} from "./eq-core.js";

const $ = id => document.getElementById(id);
const audio = $("audio");
const engine = new AudioEngine(audio);
const chart = new ResponseChart($("response"), $("chart-legend"), $("chart-pointer"));
const OfflineContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
const canSelectOutput = typeof Context?.prototype.setSinkId === "function";
const storageKey = "xunfang-eq-presets-v1";
const draftKey = "xunfang-eq-draft-v1";
const demoUrl = "assets/listening-demo.mp3";
const routes = {
  bluetooth: ["在系统设置中配对蓝牙耳机", "配对后，在手机的媒体输出或电脑的声音设置中选中耳机，再回到这里播放。"],
  usb: ["插上 USB 小尾巴或解码耳放", "先把耳机接到小尾巴，再插入手机或电脑。若没有声音，在系统里检查是否已选中 USB 音频设备。"],
  jack: ["插入 3.5 mm 耳机", "可以使用设备的耳机孔，也可以插到兼容的转接器。插好后先播放试听片段，确认声音从耳机输出。"],
};

let profile = newProfile();
let baseline = newProfile();
let measurements = [];
let catalog = null;
let catalogError = false;
let generation = 0;
let objectUrl = "";
let demo = true;
let renderFrame = 0;
let saveTimer = 0;
let toastTimer = 0;
let lastVolume = 50;
let analysis;
let playbackPending = false;
let sink = {id: "", name: "跟随系统输出"};

function readStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

const stored = readStorage(storageKey, []);
let saved = Array.isArray(stored) ? stored.filter(item => item && typeof item.id === "string" && item.profile?.version === 1) : [];
const copy = object => JSON.parse(JSON.stringify(object));
const serialized = current => ({ version: 1, ...current });

function notify(text) {
  clearTimeout(toastTimer);
  $("toast").textContent = text;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2900);
}

function status(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function setRange(control, value) {
  control.value = value;
  const percent = (Number(control.value) - Number(control.min)) / (Number(control.max) - Number(control.min));
  control.style.setProperty("--fill", (percent * 100).toFixed(2) + "%");
}

function showDialog(id) {
  const dialog = $(id);
  if (!dialog.open) dialog.showModal();
  return dialog;
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelectorAll(".close-dialog").forEach(button => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", event => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    }
  });
}

function analysisContext() {
  const sampleRate = engine.context?.sampleRate || 48000;
  if (!OfflineContext) return engine.context;
  if (!analysis || analysis.sampleRate !== sampleRate) {
    try { analysis = new OfflineContext(1, 1, sampleRate); }
    catch { return engine.context; }
  }
  return analysis;
}

function calculate() {
  const bands = filtersFor(profile);
  const context = analysisContext();
  const curve = responseCurve(context, bands, FREQ_AXIS);
  const preamp = effectivePreamp(profile, FREQ_AXIS, curve);
  return { bands, curve, preamp, context };
}

$("curve-view").onchange=()=>scheduleUpdate(false);
function scheduleUpdate(persist = true) {
  if (!renderFrame) {
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      const { bands, curve, preamp, context } = calculate();
      engine.apply(bands, preamp, profile.enabled);
      const view=$("curve-view");
      view.options[0].disabled=!measurements.length;
      if(!measurements.length) view.value="flat";
      $("chart-unavailable").hidden = !!context;
      $("chart-wrapper").hidden = $("chart-legend").hidden = !context;
      if (context) chart.set(view.value==="flat"?[]:measurements, curve, profile.enabled);
      $("preamp").value = profile.auto ? preamp.toFixed(1) : profile.preamp.toFixed(1);
      $("enable-eq").setAttribute("aria-pressed", String(profile.enabled));
      $("bypass").setAttribute("aria-pressed", String(!profile.enabled));
    });
  }
  if (persist) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => writeStorage(draftKey, { current: serialized(profile), initial: serialized(baseline) }), 180);
  }
}

const toneControls = TONES.map((tone, index) => {
  const root = document.createElement("div");
  root.className = "tone-control";
  const top = document.createElement("div");
  top.className = "tone-top";
  const label = document.createElement("label");
  label.htmlFor = `tone-${index}`;
  label.textContent = tone.name;
  const output = document.createElement("output");
  output.htmlFor = label.htmlFor;
  const range = document.createElement("input");
  range.type = "range";
  range.className = "range";
  range.id = label.htmlFor;
  range.min = "-9";
  range.max = "9";
  range.step = "0.1";
  range.addEventListener("input", () => {
    profile.tone[index] = Number(range.value);
    showTone(index);
    scheduleUpdate();
  });
  top.append(label, output);
  root.append(top, range);
  $("tone-controls").append(root);
  return {range, output};
});

function showTone(index) {
  const {range, output} = toneControls[index];
  const value = profile.tone[index];
  setRange(range, value);
  output.textContent = (value > 0 ? "+" : "") + value.toFixed(1) + " dB";
}

function filterField(title, element) {
  const label = document.createElement("label");
  label.className = "filter-field";
  label.append(title, element);
  return label;
}

function makeNumber(value, min, max, step, disabled, update) {
  const element = document.createElement("input");
  element.type = "number";
  element.min = min;
  element.max = max;
  element.step = step;
  element.value = value;
  element.disabled = disabled;
  let previous = value;
  element.addEventListener("change", () => {
    if (Number.isFinite(element.valueAsNumber)) {
      previous = clamp(element.valueAsNumber, min, max);
      update(previous);
    } else element.value = previous;
  });
  return element;
}

function renderFilters() {
  $("filter-rows").replaceChildren(...profile.bands.map((band, index) => {
    const row = document.createElement("div");
    row.className = "filter-row";
    const active = document.createElement("input");
    active.type = "checkbox";
    active.checked = band.active;
    active.setAttribute("aria-label", `启用频段 ${index + 1}`);
    active.addEventListener("change", () => {
      band.active = active.checked;
      scheduleUpdate();
    });
    const type = document.createElement("select");
    type.setAttribute("aria-label", `频段 ${index + 1} 类型`);
    for (const [key, name] of Object.entries(FILTER_TYPES)) type.add(new Option(name, key));
    type.value = band.type;
    type.addEventListener("change", () => {
      profile.bands[index] = normalizeBand({...band, type: type.value});
      renderFilters();
      $("filter-rows").children[index].querySelector("select").focus();
      scheduleUpdate();
    });
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "range band-slider";
    slider.min = "-30";
    slider.max = "24";
    slider.step = "0.1";
    slider.setAttribute("aria-label", `频段 ${index + 1} 增益，单位 dB`);
    setRange(slider, band.gain);
    const numericField = (label, property, min, max, step, disabled = false) => {
      const input = makeNumber(band[property], min, max, step, disabled, value => {
        band[property] = value;
        input.value = value;
        if (property === "gain") setRange(slider, value);
        scheduleUpdate();
      });
      return filterField(label, input);
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button";
    remove.setAttribute("aria-label", `移除频段 ${index + 1}`);
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"/></svg>';
    remove.addEventListener("click", () => {
      profile.bands.splice(index, 1);
      renderFilters();
      $("filter-rows").children[Math.min(index, profile.bands.length - 1)]?.querySelector("button").focus();
      if (!profile.bands.length) $("add-band").focus();
      scheduleUpdate();
    });
    const gain = numericField("增益 dB", "gain", -30, 24, 0.1);
    slider.addEventListener("input", () => {
      band.gain = Number(slider.value);
      gain.querySelector("input").value = slider.value;
      setRange(slider, band.gain);
      scheduleUpdate();
    });
    row.append(active, filterField("类型", type), numericField("频率 Hz", "frequency", 20, 20000, 1),
      gain, numericField("Q 值", "q", 0.1, 24, 0.01, band.type !== "peaking"), remove, slider);
    return row;
  }));
  $("band-count").textContent = `${profile.bands.length} / ${MAX_BANDS} 段`;
  $("fill-bands").disabled = $("add-band").disabled = profile.bands.length >= MAX_BANDS;
  $("auto-preamp").checked = profile.auto;
  $("preamp").disabled = profile.auto;
}

function renderProfile(persist = true) {
  $("active-preset").textContent = profile.name;
  TONES.forEach((_, index) => showTone(index));
  renderFilters();
  scheduleUpdate(persist);
}

function showSource(entry, title, message) {
  $("model-label").textContent = title;
  $("data-note").textContent = message;
  $("data-source").hidden = !entry;
  if (entry) $("data-source").href = catalog.link(entry);
  const select = $("measurements");
  select.replaceChildren();
  if (!entry) {
    select.add(new Option("无", ""));
    select.disabled = true;
    return;
  }
  const group = catalog.groups.get(entry.name.toLowerCase());
  for (const item of group.sources) select.add(new Option(item.source, item.path));
  select.value = entry.path;
  select.disabled = group.sources.length < 2;
}

async function selectEntry(entry, custom = null, initial = null) {
  const token = ++generation;
  const group = catalog.groups.get(entry.name.toLowerCase());
  const savedMode = profile.enabled;
  measurements = [];
  showSource(entry, group.title, "载入频响及预设…");
  // Leave the current audio settings in effect until another profile is ready.
  scheduleUpdate(false);
  const data = await catalog.profile(entry);
  if (token !== generation) return;

  measurements = data.measurements;
  $("curve-view").value=measurements.length?"measured":"flat";
  profile = {
    ...newProfile(), ...(measurements.length ? data.preset : {}),
    name: measurements.length && data.preset ? `AutoEq · ${group.title}` : `手动调音 · ${group.title}`,
    enabled: savedMode, model: entry.name, path: entry.path, ...custom,
  };
  baseline = copy(initial || profile);
  const pieces = [entry.source];
  if (!data.measurements.length) pieces.push("无可绘制的实测数据");
  if (!data.preset) pieces.push("可手动调音");
  if (data.availableAgain) pieces.push("数据未全部载入，稍后可重新选择");
  showSource(entry, group.title, pieces.join(" · "));
  renderProfile();
}

function useManual(custom = newProfile(), initial = null) {
  generation++;
  profile = copy(custom);
  baseline = copy(initial || (custom.name === "手动调音" ? newProfile() : profile));
  measurements = [];
  showSource(null, custom.model || "手动调音", "图中显示当前 EQ 调节量。");
  renderProfile();
}

function applyProfile(custom, initial = null) {
  const item = catalog?.byPath.get(custom.path);
  if (item) void selectEntry(item, custom, initial);
  else useManual(custom, initial);
}

function renderModelList() {
  const list = $("model-results");
  if (!catalog) {
    list.replaceChildren();
    $("model-count").textContent = catalogError ? "耳机索引未载入。你仍然可以手动调音或导入预设。" : "载入索引…";
    return;
  }
  const query = $("model-search").value.trim();
  const {items, count} = catalog.search(query);
  $("model-count").textContent = query
    ? count ? `找到 ${count.toLocaleString("zh-CN")} 个型号${count > items.length ? "，请补充关键词缩小范围" : ""}。` : "未找到型号。可以试试英文名或更完整的型号。"
    : `AutoEq 索引 · ${count.toLocaleString("zh-CN")} 个收录名称`;
  list.replaceChildren(...items.map(group => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "model-result";
    const title = document.createElement("strong");
    title.textContent = group.title;
    const detail = document.createElement("span");
    detail.textContent = `${group.title === group.name ? "" : group.name + " · "}${group.sources.length} 个测量来源`;
    button.append(title, detail);
    button.addEventListener("click", () => {
      $("model-dialog").close();
      void selectEntry(group.sources[0]);
    });
    return button;
  }));
}

$("browse-models").addEventListener("click", () => {
  $("model-search").value = "";
  showDialog("model-dialog");
  renderModelList();
  $("model-search").focus();
});
$("model-search").addEventListener("input", renderModelList);
$("measurements").addEventListener("change", () => {
  const entry = catalog?.byPath.get($("measurements").value);
  if (entry) void selectEntry(entry);
});
$("manual").addEventListener("click", () => useManual());
$("reset").addEventListener("click", () => {
  profile = {...copy(baseline), enabled: profile.enabled};
  renderProfile();
  notify("已恢复此预设的初始参数");
});
$("bypass").addEventListener("click", () => {
  profile.enabled = false;
  scheduleUpdate();
});
$("enable-eq").addEventListener("click", () => {
  profile.enabled = true;
  scheduleUpdate();
});
$("fill-bands").addEventListener("click", () => {
  const centers = Array.from({length: MAX_BANDS}, (_, i) =>
    Math.round(20 * (20000 / 20) ** (i / (MAX_BANDS - 1))));
  // Fill the largest remaining gaps first when extending an existing preset.
  while (profile.bands.length < MAX_BANDS) {
    const distance = frequency => profile.bands.reduce((gap, band) =>
      Math.min(gap, Math.abs(Math.log2(frequency / band.frequency))), Infinity);
    const frequency = centers.reduce((best, candidate) =>
      distance(candidate) > distance(best) ? candidate : best);
    profile.bands.push(normalizeBand({type: "peaking", frequency, gain: 0, q: 1.4}));
  }
  profile.bands.sort((a,b) => a.frequency - b.frequency);
  renderFilters();
  scheduleUpdate();
});
$("add-band").addEventListener("click", () => {
  if (profile.bands.length >= MAX_BANDS) return;
  profile.bands.push(normalizeBand({type: "peaking", frequency: 1000, gain: 0, q: 1}));
  renderFilters();
  $("filter-rows").lastElementChild.querySelector("select").focus();
  scheduleUpdate();
});
$("auto-preamp").addEventListener("change", () => {
  if (!$("auto-preamp").checked) profile.preamp = calculate().preamp;
  profile.auto = $("auto-preamp").checked;
  $("preamp").disabled = profile.auto;
  scheduleUpdate();
});
$("preamp").addEventListener("change", () => {
  if (Number.isFinite($("preamp").valueAsNumber)) profile.preamp = clamp($("preamp").valueAsNumber, -36, 0);
  scheduleUpdate();
});
$("login").addEventListener("click", () => showDialog("login-dialog"));

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function renderTime() {
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  $("seek").disabled = !duration;
  $("seek").max = duration || 1;
  setRange($("seek"), duration ? audio.currentTime : 0);
  $("position").textContent = formatTime(audio.currentTime);
  $("duration").textContent = formatTime(duration);
}

function renderPlay() {
  const isPlaying = !audio.paused && !audio.ended;
  const label = isPlaying ? "暂停" : "播放";
  $("play-toggle").title = label;
  $("play-toggle").setAttribute("aria-label", label);
  $("play-icon").setAttribute("href", isPlaying ? "#i-pause" : "#i-play");
}

function openAudio() { $("audio-file").click(); }
$("choose-file").addEventListener("click", openAudio);
$("pick-another").addEventListener("click", openAudio);
function changeTrack(file) {
  audio.pause();
  status("player-status", "");
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = file ? URL.createObjectURL(file) : "";
  demo = !file;
  audio.src = objectUrl || demoUrl;
  $("track-name").textContent = file?.name || "寻芳阁试听片段";
  $("track-name").title = $("track-name").textContent;
  $("track-detail").textContent = file ? "本地文件" : "内置音频";
  renderTime();
  renderPlay();
}
$("audio-file").addEventListener("change", event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (!file.size) { status("player-status", "这个文件为空，请另选一个音频文件。"); return; }
  changeTrack(file);
});

async function playTrack() {
  if (playbackPending) return;
  playbackPending = true;
  status("player-status", "");
  try {
    engine.prepare();
    const {bands, preamp} = calculate();
    engine.apply(bands, preamp, profile.enabled, audio.paused);
    await engine.play();
    scheduleUpdate(false);
  } catch (error) {
    if (error.name === "NotAllowedError") status("player-status", "播放需要浏览器许可。请再点击一次播放，或用系统浏览器打开。");
    else if (error.name === "NotSupportedError") status("player-status", "浏览器无法播放此文件。请试试 MP3、WAV 或 M4A。");
    else if (error.name !== "AbortError") status("player-status", error.message || "播放失败，请重试。");
  } finally {
    playbackPending = false;
    renderPlay();
  }
}

$("play-toggle").addEventListener("click", () => {
  if (audio.paused) void playTrack();
  else audio.pause();
});
$("play-demo").addEventListener("click", () => {
  if (!demo || audio.error) changeTrack(null);
  if (Number.isFinite(audio.duration)) audio.currentTime = 0;
  void playTrack();
});
$("restart-track").addEventListener("click", () => {
  if (Number.isFinite(audio.duration)) audio.currentTime = 0;
});
$("seek").addEventListener("input", () => {
  if (Number.isFinite(audio.duration)) audio.currentTime = Number($("seek").value);
  renderTime();
});
function setVolume(value) {
  if (value > 0) lastVolume = value;
  setRange($("volume"), value);
  $("volume-value").textContent = value + "%";
  $("toggle-mute").setAttribute("aria-pressed", String(value === 0));
  $("toggle-mute").setAttribute("aria-label", value === 0 ? "取消静音" : "静音");
  $("toggle-mute").title = value === 0 ? "取消静音" : "静音";
  engine.setVolume(value / 100);
}
$("volume").addEventListener("input", () => setVolume(Number($("volume").value)));
$("toggle-mute").addEventListener("click", () => setVolume(Number($("volume").value) === 0 ? lastVolume : 0));
for (const event of ["timeupdate", "loadedmetadata", "durationchange", "emptied"]) audio.addEventListener(event, renderTime);
for (const event of ["play", "playing", "pause", "ended"]) audio.addEventListener(event, renderPlay);
audio.addEventListener("error", () => {
  status("player-status", demo ? "试听片段加载失败，请重试或选择本地音乐。" : "浏览器无法读取此文件。请试试 MP3、WAV 或 M4A。");
  renderPlay();
});
setVolume(50);
renderTime();

$("usb-result").textContent = usbHint();
$("identify-usb").disabled = !supportsUsbPicker();
$("identify-usb").onclick = async () => {
  const result = $("usb-result");
  try {
    const device = await pickUsb();
    const info = await describeDevice("usb", device);
    const names = catalog ? Array.from(catalog.groups.values(), group => group.name) : [];
    const matches = new Set(info.candidates.map(label => resolveDevice(label, names)).filter(Boolean));
    if (matches.size !== 1) {
      result.textContent = "已读到「" + info.display + "」。耳机型号未确定，可点「查找耳机」或「手动调音」。";
      return;
    }
    const [name] = matches;
    const group = catalog.groups.get(name.toLowerCase());
    result.textContent = "已匹配 " + name;
    await selectEntry(group.sources.find(source => catalog.bundled[source.path]?.csv) || group.sources[0]);
  } catch (error) { result.textContent = error.message; }
};
for (const button of document.querySelectorAll("[data-route]")) {
  button.addEventListener("click", () => {
    for (const item of document.querySelectorAll("[data-route]")) item.setAttribute("aria-pressed", String(item === button));
    const [title, detail] = routes[button.dataset.route];
    $("route-help").querySelector("strong").textContent = title;
    $("route-help").querySelector("p").textContent = detail;
  });
}
for (const button of document.querySelectorAll("[data-channel]")) {
  button.addEventListener("click", async () => {
    if (Number($("volume").value) === 0) { status("device-status", "把音量调高一点，再试听声道。"); return; }
    const wasPlaying = !audio.paused;
    audio.pause();
    try {
      await engine.testChannel(button.dataset.channel);
      scheduleUpdate(false);
      status("device-status", `已播放${button.textContent}测试音。${wasPlaying ? "音乐已暂停。" : ""}`);
    } catch {
      status("device-status", "暂时无法播放测试音。请确认音频输出，或在系统浏览器里重试。");
    }
  });
}

async function selectSink(device) {
  $("output-status").textContent = "";
  try {
    await engine.setOutput(device.id);
    sink = device;
    $("output-name").textContent = sink.name;
    $("output-name").title = sink.name;
    status("device-status", "");
    $("output-dialog").close();
    scheduleUpdate(false);
  } catch {
    $("output-status").textContent = "无法切换到该设备。请在系统的媒体输出或声音设置中选择。";
  }
}

async function renderOutputs() {
  $("output-options").replaceChildren();
  const media = navigator.mediaDevices;
  const nativePicker = canSelectOutput && typeof media?.selectAudioOutput === "function";
  $("native-output").hidden = !nativePicker;
  $("output-status").textContent = "";
  if (!canSelectOutput || !media?.enumerateDevices) {
    $("output-status").textContent = "当前浏览器使用系统输出。切换蓝牙或有线设备后可继续试听。";
    return;
  }
  let devices = [];
  try { devices = await media.enumerateDevices(); } catch { /* System routing remains available. */ }
  if (!$("output-dialog").open) return;
  const selectables = devices.filter(device => device.kind === "audiooutput" && device.label &&
    device.deviceId && !["default", "communications"].includes(device.deviceId));
  const labels = await Promise.all(selectables.map(device => describeDevice("audio", device)));
  if (!$("output-dialog").open) return;
  $("output-options").replaceChildren(...selectables.map((device, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "model-result";
    button.textContent = labels[index].display + (sink.id === device.deviceId ? "（当前）" : "");
    button.addEventListener("click", () => void selectSink({id: device.deviceId, name: labels[index].display}));
    return button;
  }));
  if (!selectables.length && !nativePicker) $("output-status").textContent = "浏览器未提供可选设备。可以在系统设置中切换输出。";
}
$("output-button").addEventListener("click", () => {
  showDialog("output-dialog");
  void renderOutputs();
});
$("default-output").addEventListener("click", () => {
  void selectSink({id: "", name: "跟随系统输出"});
});
$("native-output").addEventListener("click", async () => {
  try {
    const chosen = await navigator.mediaDevices.selectAudioOutput();
    await selectSink({id: chosen.deviceId, name: (await describeDevice("audio", chosen)).display});
  } catch {
    $("output-status").textContent = "没有选择设备。可继续使用系统默认输出。";
  }
});
navigator.mediaDevices?.addEventListener("devicechange", async () => {
  if ($("output-dialog").open) void renderOutputs();
  if (!sink.id) return;
  let outputs;
  try { outputs = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audiooutput" && device.deviceId); }
  catch { return; }
  if (outputs.length && !outputs.some(device => device.deviceId === sink.id)) {
    audio.pause();
    try { await engine.setOutput(""); } catch { /* A subsequent selection can recover output. */ }
    sink = {id: "", name: "跟随系统输出"};
    $("output-name").textContent = sink.name;
    $("output-name").title = sink.name;
    status("device-status", "所选设备已断开。请检查系统输出，再点播放。");
  }
});

function renderSaved() {
  $("saved-presets").replaceChildren(...saved.map(item => {
    const row = document.createElement("li");
    const load = document.createElement("button");
    load.type = "button";
    load.className = "saved-load";
    load.textContent = item.profile.name;
    load.title = item.profile.name;
    load.addEventListener("click", () => {
      try {
        applyProfile(validateProfile(item.profile));
        notify("已载入预设");
      } catch { notify("无法读取这个预设"); }
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-text";
    remove.textContent = "移除";
    remove.setAttribute("aria-label", `移除预设 ${item.profile.name}`);
    remove.addEventListener("click", () => {
      if (!window.confirm(`移除预设「${item.profile.name}」？`)) return;
      const rest = saved.filter(entry => entry.id !== item.id);
      if (!writeStorage(storageKey, rest)) { notify("浏览器未能修改预设"); return; }
      saved = rest;
      renderSaved();
      $("save").focus();
    });
    row.append(load, remove);
    return row;
  }));
}
renderSaved();
$("save").addEventListener("click", () => {
  $("preset-name").value = profile.name.slice(0, 64);
  showDialog("save-dialog");
  $("preset-name").select();
});
$("save-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("preset-name").value.trim();
  if (!name) { $("preset-name").focus(); return; }
  const item = {id: globalThis.crypto?.randomUUID?.() || String(Date.now()), profile: serialized({...copy(profile), name})};
  const updated = [item, ...saved];
  if (!writeStorage(storageKey, updated)) {
    $("save-dialog").close();
    notify("浏览器不允许保存。可使用导出下载预设。");
    return;
  }
  saved = updated;
  renderSaved();
  $("save-dialog").close();
  notify("预设已保存");
});

$("import").addEventListener("click", () => $("preset-file").click());
$("preset-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (file.size > 128000) { notify("预设文件超过 128 KB，请选择 EQ 文本或本站 JSON。"); return; }
  try {
    const text = (await file.text()).trim();
    const imported = text.startsWith("{")
      ? validateProfile(JSON.parse(text))
      : { ...newProfile(), ...parseApo(text), name: file.name.replace(/\.[^.]+$/u, "").slice(0, 64) || "导入的预设" };
    applyProfile(imported);
    notify("预设已导入");
  } catch (error) {
    notify(error instanceof SyntaxError ? "这个 JSON 无法读取。" : error.message);
  }
});

function download(name, text, type) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], {type}));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function profileHash(current) {
  const bytes = new TextEncoder().encode(JSON.stringify(serialized(current)));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}
function fromHash() {
  const encoded = location.hash.slice(4);
  if (!location.hash.startsWith("#eq=") || !encoded || encoded.length > 14000) return null;
  const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
  return validateProfile(JSON.parse(new TextDecoder().decode(bytes)));
}
$("export").addEventListener("click", () => showDialog("export-dialog"));
for (const button of document.querySelectorAll("[data-format]")) {
  button.addEventListener("click", async () => {
    const format = button.dataset.format;
    const base = profile.name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-").slice(0, 65) || "xunfang-eq";
    if (format === "url") {
      const url = new URL(location.href);
      url.search = "";
      url.hash = "eq=" + profileHash(profile);
      try {
        await navigator.clipboard.writeText(url.href);
        $("export-dialog").close();
        notify("已复制预设链接");
      } catch {
        window.prompt("复制这个预设链接", url.href);
      }
      return;
    }
    if (format === "json") download(base + ".json", JSON.stringify(serialized(profile), null, 2), "application/json");
    else {
      const {bands, preamp, context} = calculate();
      if (format === "apo") download(base + "-APO.txt", toApo(bands, preamp), "text/plain;charset=utf-8");
      if (format === "wavelet") {
        if (!context) { notify("这个浏览器无法计算 Wavelet 曲线，可导出参数 EQ 文本。"); return; }
        const curve = responseCurve(context, bands, WAVELET_HZ);
        download(base + "-Wavelet.txt", toWavelet(curve), "text/plain;charset=utf-8");
      }
    }
    $("export-dialog").close();
  });
}

async function initialize() {
  renderProfile(false);
  const startingGeneration = generation;
  try {
    catalog = await Catalog.open();
  } catch {
    catalogError = true;
  }
  if ($("model-dialog").open) renderModelList();
  if (startingGeneration !== generation) return;
  let shared;
  try { shared = fromHash(); } catch { notify("这个预设链接无法读取。"); }
  if (shared) { applyProfile(shared); return; }
  const model = new URLSearchParams(location.search).get("model");
  if(new URLSearchParams(location.search).has("manual")){useManual();return;}
  if (model && catalog) {
    const key = catalog.translate(model);
    const {items} = catalog.search(model);
    const group = items.find(item => item.key === key) || (items.length === 1 ? items[0] : null);
    if (group) { await selectEntry(group.sources.find(s=>catalog.bundled[s.path]?.csv)||group.sources[0]); return; }
    showDialog("model-dialog");
    $("model-search").value = model.slice(0, 220);
    renderModelList();
  }
  const draft = readStorage(draftKey, null);
  if (draft) {
    try {
      const current = validateProfile(draft.current || draft);
      const initial = draft.initial ? validateProfile(draft.initial) : null;
      applyProfile(current, initial);
      return;
    } catch { /* Load the default model below. */ }
  }
  {
    useManual();
    if (catalogError) $("data-note").textContent = "耳机索引未载入，仍可手动调音或导入预设。";
  }
}

void initialize();
