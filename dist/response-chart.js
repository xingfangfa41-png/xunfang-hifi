const COLORS = { measured: "#215bce", target: "#aa5c16", predicted: "#8037ae", eq: "#aa5c16" };
export const FREQ_AXIS = Float32Array.from({length: 481}, (_, i) => 20 * 10 ** (i * 3 / 480));

function valueAt(frequency, rows, column) {
  if (!rows.length || frequency < rows[0][0] || frequency > rows.at(-1)[0]) return NaN;
  let low = 0;
  let high = rows.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (rows[mid][0] > frequency) high = mid;
    else low = mid;
  }
  const a = rows[low];
  const b = rows[high];
  const distance = Math.log(b[0] / a[0]);
  if (!distance || frequency === a[0]) return a[column];
  if (frequency === b[0]) return b[column];
  return a[column] + Math.log(frequency / a[0]) / distance * (b[column] - a[column]);
}

const rangeLabels = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const shortHz = hz => hz >= 1000 ? (hz / 1000).toFixed(hz >= 10000 || hz % 1000 === 0 ? 0 : 1) + "k" : String(Math.round(hz));

export class ResponseChart {
  constructor(canvas, legend, popup) {
    this.canvas = canvas;
    this.legend = legend;
    this.popup = popup;
    this.series = [];
    this.pointer = null;
    this.draw = this.draw.bind(this);
    if (globalThis.ResizeObserver) new ResizeObserver(this.draw).observe(canvas);
    else window.addEventListener("resize", this.draw);
    canvas.addEventListener("pointermove", event => {
      if (event.pointerType !== "touch") this.movePointer(event);
    });
    canvas.addEventListener("click", event => this.movePointer(event));
    canvas.addEventListener("pointerleave", () => {
      this.pointer = null;
      this.popup.hidden = true;
      this.draw();
    });
  }

  set(measured, transfer, enabled) {
    const frequencies = FREQ_AXIS;
    const series = [];
    if (measured.length) {
      const raw = frequencies.map(hz => valueAt(hz, measured, 1));
      const target = frequencies.map(hz => valueAt(hz, measured, 2));
      series.push({ name: "实测频响", color: COLORS.measured, data: raw });
      if (target.some(Number.isFinite)) series.push({ name: "AutoEq 目标", color: COLORS.target, data: target, dash: [6, 5] });
      if (enabled) {
        series.push({ name: "EQ 后（预计）", color: COLORS.predicted, data: raw.map((db, i) => db + transfer[i]), dash: [3, 4] });
      }
    } else {
      series.push({name:"0 dB 参考线",color:COLORS.measured,data:new Float32Array(transfer.length),dash:[5,4]});
      if(enabled) series.push({name:"EQ 调节量",color:COLORS.eq,data:transfer});
    }

    const key = series.map(item => item.name).join("|");
    if (this.legendKey !== key) {
      this.legendKey = key;
      this.legend.replaceChildren(...series.map(item => {
        const text = document.createElement("span");
        text.className = "legend-item";
        const line = document.createElement("span");
        line.className = item.dash ? "swatch swatch-dashed" : "swatch";
        line.style.setProperty("--curve-color", item.color);
        text.append(line, item.name);
        return text;
      }));
    }
    this.series = series;
    this.measured = measured.length > 0;
    this.draw();
  }

  movePointer(event) {
    if (!this.layout) return;
    const rect = this.canvas.getBoundingClientRect();
    const {left, right, top, bottom} = this.layout;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    this.pointer = x >= left && x <= right && y >= top && y <= bottom
      ? Math.round((x - left) / (right - left) * (FREQ_AXIS.length - 1))
      : null;
    this.draw();
  }

  draw() {
    const { canvas, series } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height || !series.length) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const left = width < 380 ? 36 : 45;
    const right = width - 17;
    const top = 22;
    const bottom = height - 29;
    this.layout = { left, right, top, bottom };
    let lower = -10;
    let upper = 10;
    for (const item of series) for (const db of item.data) {
      if (Number.isFinite(db)) {
        lower = Math.min(lower, db - 0.5);
        upper = Math.max(upper, db + 0.5);
      }
    }
    const step = upper - lower > 50 ? 15 : upper - lower > 30 ? 10 : 5;
    lower = Math.floor(lower / step) * step;
    upper = Math.ceil(upper / step) * step;
    const x = hz => left + Math.log10(hz / 20) / 3 * (right - left);
    const y = db => bottom - (db - lower) / (upper - lower) * (bottom - top);

    context.font = `${width < 440 ? 10 : 12}px Inter, system-ui, sans-serif`;
    context.fillStyle = "#4d6079";
    context.textBaseline = "middle";
    context.textAlign = "left";
    context.fillText(this.measured ? "相对电平 (dB)" : "调节量 (dB)", left, 11);
    const line = (x1, y1, x2, y2, color) => {
      context.strokeStyle = color;
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
    };
    context.lineWidth = 1;
    const ticks = width < 420 ? [20, 100, 500, 2000, 10000, 20000] : rangeLabels;
    for (const frequency of ticks) {
      const pixel = x(frequency);
      line(pixel, top, pixel, bottom, "#dce4ed");
      context.textAlign = frequency === 20000 ? "right" : "center";
      context.fillText(shortHz(frequency), pixel, bottom + 15);
    }
    context.textAlign = "right";
    for (let db = lower; db <= upper; db += step) {
      const pixel = y(db);
      line(left, pixel, right, pixel, db === 0 ? "#9baac0" : "#dce4ed");
      context.fillText(String(db), left - 7, pixel);
    }

    context.save();
    context.beginPath();
    context.rect(left - 1, top - 1, right - left + 2, bottom - top + 2);
    context.clip();
    for (const item of series) {
      context.beginPath();
      context.lineWidth = item.dash ? 1.65 : 2.25;
      context.strokeStyle = item.color;
      context.setLineDash(item.dash || []);
      let started = false;
      item.data.forEach((db, i) => {
        if (!Number.isFinite(db)) { started = false; return; }
        const px = x(FREQ_AXIS[i]);
        if (started) context.lineTo(px, y(db));
        else context.moveTo(px, y(db));
        started = true;
      });
      context.stroke();
    }
    context.restore();
    const i = this.pointer;
    if (i === null) {
      this.popup.hidden = true;
      return;
    }
    const hz = FREQ_AXIS[i];
    const pixel = x(hz);
    line(pixel, top, pixel, bottom, "#959489");
    this.popup.textContent = `${Math.round(hz).toLocaleString("zh-CN")} Hz\n` + series
      .filter(item => Number.isFinite(item.data[i]))
      .map(item => `${item.name}  ${item.data[i].toFixed(1)} dB`).join("\n");
    this.popup.hidden = false;
    this.popup.style.left = Math.max(6, Math.min(width - this.popup.offsetWidth - 6, pixel + 9)) + "px";
    this.popup.style.top = "25px";
  }
}
