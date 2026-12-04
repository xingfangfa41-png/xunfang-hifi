export const MAX_BANDS = 32;
export const TONES = [
  { name: "低频", type: "lowshelf", frequency: 110, q: 0.71 },
  { name: "人声", type: "peaking", frequency: 1600, q: 1 },
  { name: "高频", type: "highshelf", frequency: 6500, q: 0.71 },
];
export const FILTER_TYPES = {
  peaking: "峰值",
  lowshelf: "低搁架",
  highshelf: "高搁架",
};
const APO_TYPES = { PK: "peaking", LS: "lowshelf", LSC: "lowshelf", HS: "highshelf", HSC: "highshelf" };

export const clamp = (number, min, max) => Math.min(max, Math.max(min, number));
const number = (value, fallback) => Number.isFinite(value) ? value : fallback;

export function newProfile() {
  return { name: "手动调音", model: "", path: "", tone: [0, 0, 0], bands: [], preamp: 0, auto: true, enabled: true };
}

export function normalizeBand(band) {
  const type = Object.hasOwn(FILTER_TYPES, band.type) ? band.type : "peaking";
  return {
    type,
    frequency: clamp(number(band.frequency, 1000), 20, 20000),
    gain: clamp(number(band.gain, 0), -30, 24),
    q: type === "peaking" ? clamp(number(band.q, 1), 0.1, 24) : 0.71,
    active: band.active !== false,
  };
}

export function validateProfile(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.bands) || value.bands.length > MAX_BANDS ||
      value.bands.some(band => !band || !Object.hasOwn(FILTER_TYPES, band.type) ||
        !Number.isFinite(band.frequency) || !Number.isFinite(band.gain))) {
    throw new Error("无法识别此预设。请选择本站导出的 JSON 或参数 EQ 文本。");
  }
  const trim = (input, limit) => typeof input === "string" ? input.trim().slice(0, limit) : "";
  return {
    name: trim(value.name, 64) || "自定义预设",
    model: trim(value.model, 200),
    path: trim(value.path, 400),
    tone: TONES.map((_, index) => clamp(number(value.tone?.[index], 0), -9, 9)),
    bands: value.bands.map(normalizeBand),
    preamp: clamp(number(value.preamp, 0), -36, 0),
    auto: value.auto !== false,
    enabled: value.enabled !== false,
  };
}

export function parseApo(text) {
  let preamp = 0;
  const bands = [];
  for (const line of text.split(/\r?\n/u)) {
    const gain = line.match(/^\s*Preamp:\s*([+-]?[\d.]+)\s*dB\b/iu);
    if (gain) preamp += Number(gain[1]);
    if (!/^\s*Filter\s*(?:\d+)?\s*:/iu.test(line)) continue;
    const parsed = line.match(/^\s*Filter\s*(?:\d+)?\s*:\s*(ON|OFF)\s+(PK|LSC?|HSC?)\s+Fc\s+([\d.]+)\s+Hz\s+Gain\s+([+-]?[\d.]+)\s+dB(?:\s+Q\s+([\d.]+))?/iu);
    if (!parsed) throw new Error("这个文件有暂不支持的滤波器。目前可导入峰值及高、低搁架滤波。");
    const [, active, type, frequency, bandGain, q] = parsed;
    bands.push(normalizeBand({ type: APO_TYPES[type.toUpperCase()], active: active.toUpperCase() === "ON",
      frequency: Number(frequency), gain: Number(bandGain), q: q ? Number(q) : 0.71 }));
  }
  if (!bands.length || bands.length > MAX_BANDS || !Number.isFinite(preamp)) {
    throw new Error("找不到可用的参数 EQ 频段，或频段数超过 " + MAX_BANDS + "。");
  }
  return { bands, preamp: clamp(preamp, -36, 0) };
}

export function filtersFor(profile) {
  const toneFilters = TONES.map(({type, frequency, q}, index) => normalizeBand({type, frequency, q, gain: profile.tone[index]}));
  return [...profile.bands, ...toneFilters];
}

export function setFilter(node, band, sampleRate, time) {
  node.type = band.type;
  const values = [
    [node.frequency, Math.min(band.frequency, sampleRate * 0.499)],
    [node.gain, band.active ? band.gain : 0],
    [node.Q, band.q],
  ];
  for (const [parameter, value] of values) {
    if (time === undefined) parameter.value = value;
    else {
      parameter.cancelScheduledValues(time);
      parameter.setTargetAtTime(value, time, 0.012);
    }
  }
}

export function responseCurve(context, filters, frequencies) {
  const values = new Float32Array(frequencies.length);
  if (!context) return values;
  const input = Float32Array.from(frequencies, frequency => Math.min(frequency, context.sampleRate * 0.499));
  const magnitude = new Float32Array(input.length);
  const phase = new Float32Array(input.length);
  for (const band of filters) {
    if (!band.active || band.gain === 0) continue;
    const filter = context.createBiquadFilter();
    setFilter(filter, band, context.sampleRate);
    filter.getFrequencyResponse(input, magnitude, phase);
    for (let i = 0; i < values.length; i++) {
      values[i] += 20 * Math.log10(Math.max(0.000001, magnitude[i]));
    }
  }
  return values;
}

export function effectivePreamp(profile, frequencies, curve) {
  if (!profile.auto) return profile.preamp;
  let peak = 0;
  for (let i = 0; i < frequencies.length; i++) peak = Math.max(peak, curve[i]);
  return Math.min(profile.preamp, -Math.ceil(peak * 10) / 10);
}

export function toApo(filters, preamp) {
  const names = { peaking: "PK", lowshelf: "LSC", highshelf: "HSC" };
  const filtersText = filters.filter(filter => filter.active && filter.gain !== 0).map((band, index) =>
    `Filter ${index + 1}: ON ${names[band.type]} Fc ${band.frequency} Hz Gain ${band.gain.toFixed(2)} dB Q ${band.q.toFixed(2)}`);
  if (!filtersText.length) filtersText.push("Filter 1: ON PK Fc 1000 Hz Gain 0.00 dB Q 1.00");
  return [`Preamp: ${preamp.toFixed(1)} dB`, ...filtersText].join("\n") + "\n";
}

export const WAVELET_HZ = [
  20,21,22,23,24,26,27,29,30,32,34,36,38,40,43,45,48,50,53,56,59,63,66,70,74,78,83,87,
  92,97,103,109,115,121,128,136,143,151,160,169,178,188,199,210,222,235,248,262,277,292,
  309,326,345,364,385,406,429,453,479,506,534,565,596,630,665,703,743,784,829,875,924,
  977,1032,1090,1151,1216,1284,1357,1433,1514,1599,1689,1784,1885,1991,2103,2221,2347,
  2479,2618,2766,2921,3086,3260,3443,3637,3842,4058,4287,4528,4783,5052,5337,5637,
  5955,6290,6644,7018,7414,7831,8272,8738,9230,9749,10298,10878,11490,12137,12821,
  13543,14305,15110,15961,16860,17809,18812,19871,
];

export function toWavelet(curve) {
  return "GraphicEQ: " + WAVELET_HZ.map((frequency, index) => `${frequency} ${curve[index].toFixed(2)}`).join("; ") + "\n";
}
