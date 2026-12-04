import { setFilter } from "./eq-core.js";

const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;

export class AudioEngine {
  constructor(element) {
    this.element = element;
    this.context = null;
    this.nodes = [];
    this.filters = [];
    this.outputVolume = 0.5;
    this.enabled = true;
    this.preamp = 0;
  }

  prepare() {
    if (this.context) return this.context;
    if (!AudioContextClass) throw new Error("当前浏览器不支持实时 EQ，请用系统浏览器打开。");
    const ctx = new AudioContextClass();
    this.source = ctx.createMediaElementSource(this.element);
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.headroom = ctx.createGain();
    this.volume = ctx.createGain();
    this.source.connect(this.dry);
    this.dry.connect(this.headroom);
    this.wet.connect(this.headroom);
    this.headroom.connect(this.volume);
    this.volume.connect(ctx.destination);
    this.context = ctx;
    this.apply(this.filters, this.preamp, this.enabled, true);
    this.setVolume(this.outputVolume, true);
    return ctx;
  }

  apply(filters, preamp, enabled, immediate = false) {
    this.filters = filters;
    this.preamp = preamp;
    this.enabled = enabled;
    const ctx = this.context;
    if (!ctx) return;
    const time = immediate ? undefined : ctx.currentTime;
    if (this.nodes.length !== filters.length || !this.wetInput) {
      if (this.wetInput) this.source.disconnect(this.wetInput);
      for (const node of this.nodes) node.disconnect();
      this.nodes = filters.map(band => {
        const node = ctx.createBiquadFilter();
        setFilter(node, band, ctx.sampleRate);
        return node;
      });
      this.wetInput = this.nodes[0] || this.wet;
      this.source.connect(this.wetInput);
      this.nodes.forEach((node, i) => node.connect(this.nodes[i + 1] || this.wet));
    } else {
      this.nodes.forEach((node, i) => setFilter(node, filters[i], ctx.sampleRate, time));
    }
    this.setGain(this.headroom, 10 ** (preamp / 20), immediate);
    this.setGain(this.dry, enabled ? 0 : 1, immediate);
    this.setGain(this.wet, enabled ? 1 : 0, immediate);
  }

  setGain(node, value, immediate) {
    if (immediate) node.gain.value = value;
    else {
      node.gain.cancelScheduledValues(this.context.currentTime);
      node.gain.setTargetAtTime(value, this.context.currentTime, 0.015);
    }
  }

  setVolume(volume, immediate = false) {
    this.outputVolume = volume;
    if (this.context) this.setGain(this.volume, volume ** 1.45, immediate);
  }

  async play() {
    const ctx = this.prepare();
    const resume = ctx.state === "running" ? Promise.resolve() : ctx.resume();
    await Promise.all([resume, this.element.play()]);
  }

  async setOutput(deviceId) {
    const ctx = this.prepare();
    if (typeof ctx.setSinkId !== "function") {
      if (deviceId) throw new Error("当前浏览器仅支持跟随系统输出。");
      return;
    }
    await ctx.setSinkId(deviceId);
  }

  async testChannel(channel) {
    const ctx = this.prepare();
    if (ctx.state !== "running") await ctx.resume();
    if (this.testSource) {
      this.testSource.stop();
      this.testSource = null;
    }

    const duration = 0.65;
    const frames = Math.ceil(duration * ctx.sampleRate);
    const buffer = ctx.createBuffer(2, frames, ctx.sampleRate);
    const samples = buffer.getChannelData(channel === "left" ? 0 : 1);
    for (let i = 0; i < frames; i++) {
      const time = i / ctx.sampleRate;
      const envelope = Math.min(1, time / 0.035, (duration - time) / 0.09);
      samples[i] = 0.10 * Math.max(0, envelope) * Math.sin(2 * Math.PI * 520 * time);
    }
    const tone = ctx.createBufferSource();
    tone.buffer = buffer;
    tone.connect(this.volume);
    tone.onended = () => {
      tone.disconnect();
      if (this.testSource === tone) this.testSource = null;
    };
    this.testSource = tone;
    tone.start();
  }
}
