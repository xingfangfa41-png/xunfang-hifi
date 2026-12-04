import { parseApo } from "./eq-core.js";

const RAW_ROOT = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/";
const GITHUB_ROOT = "https://github.com/jaakkopasanen/AutoEq/tree/master/results/";
export const DEFAULT_MODEL = "Sennheiser HD 650";
export const POPULAR_MODELS = [
  DEFAULT_MODEL, "Sennheiser HD 600", "Moondrop Aria", "Moondrop A8", "Sennheiser HD 560S",
  "Beyerdynamic DT 990 Pro", "Sony MDR-7506", "Audio-Technica ATH-M50x", "AKG K371",
  "Truthear Hexa", "Moondrop Chu", "Bamboo Forest Bird Jinghong",
];
export const normalize = text => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export class Catalog {
  constructor(rows, aliases, data) {
    this.groups = new Map();
    this.byPath = new Map();
    this.bundled = data;
    this.cache = new Map();
    this.aliases = Object.entries(aliases).sort((a, b) => b[0].length - a[0].length);
    const byEnglish = this.aliases.slice().sort((a, b) => b[1].length - a[1].length);
    const preferred = { "Sennheiser": "森海塞尔", "FiiO": "飞傲", "Beyerdynamic": "拜亚动力", "Anker": "声阔" };
    for (const [name, path, source] of rows) {
      if (!path.startsWith("./") || !name || !source) continue;
      const key = normalize(name);
      const lower = name.toLowerCase();
      if (!this.groups.has(name.toLowerCase())) {
        const brand = byEnglish.find(([, english]) => lower.startsWith(english.toLowerCase() + " "));
        const title = brand ? (preferred[brand[1]] || brand[0]) + name.slice(brand[1].length) : name;
        this.groups.set(lower, { name, key, title, sources: [] });
      }
      const entry = { name, path, source };
      this.groups.get(lower).sources.push(entry);
      this.byPath.set(path, entry);
    }
  }

  static async open() {
    const get = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error("站点数据载入失败。");
      return response.json();
    };
    const [models, aliases, bundled] = await Promise.all([
      get("assets/models.json"), get("assets/brands.json"), get("assets/bundled.json"),
    ]);
    return new Catalog(models, aliases, bundled);
  }

  translate(query) {
    const key = normalize(query);
    for (const [alias, english] of this.aliases) {
      const start = normalize(alias);
      if (key.startsWith(start)) return normalize(english) + key.slice(start.length);
    }
    return key;
  }

  search(query, limit = 45) {
    const queryKey = normalize(query);
    const key = this.translate(query);
    const alias = this.aliases.find(([name]) => queryKey.startsWith(normalize(name)));
    const brandKey = alias ? normalize(alias[1]) : "";
    const modelKey = alias ? queryKey.slice(normalize(alias[0]).length) : "";
    if (!key) {
      const items = POPULAR_MODELS.map(name => this.groups.get(name.toLowerCase())).filter(Boolean);
      return { items, count: this.groups.size };
    }
    const matches = [];
    for (const group of this.groups.values()) {
      const brandMatch = modelKey && group.key.startsWith(brandKey) && group.key.slice(brandKey.length).includes(modelKey);
      const rank = group.key === key ? 0 : group.key.endsWith(key) ? 1 : group.key.startsWith(key) ? 2 :
        brandMatch || group.key.includes(key) || normalize(group.title).includes(key) ? 3 : -1;
      if (rank >= 0) matches.push({ group, rank });
    }
    matches.sort((a, b) => a.rank - b.rank || a.group.name.length - b.group.name.length || a.group.name.localeCompare(b.group.name));
    return { items: matches.slice(0, limit).map(match => match.group), count: matches.length };
  }

  link(entry) {
    return GITHUB_ROOT + encodeURI(decodeURIComponent(entry.path.slice(2))).replaceAll("#", "%23").replaceAll("?", "%3F");
  }

  async profile(entry) {
    if (this.cache.has(entry.path)) return this.cache.get(entry.path);
    const cached = this.bundled[entry.path] || {};
    const directory = decodeURIComponent(entry.path.slice(2)).split("/").map(encodeURIComponent).join("/");
    const basename = decodeURIComponent(entry.path.split("/").at(-1));
    const base = RAW_ROOT + directory + "/" + encodeURIComponent(basename);
    const load = async extension => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(base + extension, { signal: controller.signal, credentials: "omit" });
        return { text: response.ok ? await response.text() : "", status: response.status };
      } catch {
        return { text: "", status: 0 };
      } finally {
        clearTimeout(timeout);
      }
    };
    const [csv, eq] = await Promise.all([
      cached.csv ? { text: cached.csv, status: 200 } : cached.csv === "" ? { text: "", status: 404 } : load(".csv"),
      cached.eq ? { text: cached.eq, status: 200 } : cached.eq === "" ? { text: "", status: 404 } : load("%20ParametricEQ.txt"),
    ]);
    const measurements = parseMeasurements(csv.text);
    let preset = null;
    if (eq.text) {
      try { preset = parseApo(eq.text); } catch { /* Measurements can be used without the preset. */ }
    }
    const result = { preset, measurements, availableAgain: csv.status === 0 || eq.status === 0 || csv.status >= 500 || eq.status >= 500 };
    if (!result.availableAgain) this.cache.set(entry.path, result);
    return result;
  }
}

export function parseMeasurements(text) {
  if (!text) return [];
  const [header, ...lines] = text.trim().replace(/^\uFEFF/u, "").split(/\r?\n/u);
  const columns = header.split(",").map(name => name.trim().toLowerCase());
  const freq = columns.indexOf("frequency");
  const measured = columns.indexOf("raw");
  const target = columns.indexOf("target");
  if (freq < 0 || measured < 0) return [];
  const rows = [];
  for (const line of lines) {
    const cells = line.split(",");
    const hz = Number(cells[freq]);
    const db = cells[measured]?.trim() ? Number(cells[measured]) : NaN;
    const reference = target >= 0 && cells[target]?.trim() ? Number(cells[target]) : NaN;
    if (Number.isFinite(hz) && hz > 0 && Number.isFinite(db)) rows.push([hz, db, reference]);
  }
  return rows.length >= 10 ? rows.sort((a, b) => a[0] - b[0]) : [];
}
