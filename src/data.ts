import terrainJson from "./assets/terrain.json";
import runsJson from "./assets/runs.json";

export type Diff = "green" | "blue" | "black" | "red" | "grey";

export interface Run {
  name: string;
  diff: Diff;
  groom: string;
  pts: [number, number][];
  len: number;
  top: number;
  bot: number;
  vert: number;
  pitch: number;
  maxPitch: number;
  aspect: string;
  aspectDeg: number;
}

export interface Lift {
  name: string;
  type: "chair_lift" | "gondola" | "t-bar" | "magic_carpet";
  pts: [number, number][];
  len: number;
  top: number;
  bot: number;
}

export interface Peak {
  name: string;
  ele: string;
  x: number;
  z: number;
}

interface TerrainAsset {
  grid: number;
  widthM: number;
  heightM: number;
  heightsB64: string;
}

const terrain = terrainJson as TerrainAsset;
const data = runsJson as { runs: Run[]; lifts: Lift[]; pylons: [number, number][]; peaks: Peak[]; osmDate: string };

export const RUNS = data.runs;
export const LIFTS = data.lifts;
export const PYLONS = data.pylons;
export const PEAKS = data.peaks;
export const OSM_DATE = data.osmDate;
export const GRID = terrain.grid;
export const WIDTH_M = terrain.widthM;
export const HEIGHT_M = terrain.heightM;

/** Vertical exaggeration for readability; stats use real elevations. */
export const EXAG = 1.3;
const Y_BASE = 550;

const heights: Float32Array = (() => {
  const bin = atob(terrain.heightsB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dm = new Uint16Array(bytes.buffer);
  const out = new Float32Array(dm.length);
  for (let i = 0; i < dm.length; i++) out[i] = (dm[i] ?? 0) / 10;
  return out;
})();

export function heightAt(x: number, z: number): number {
  const col = Math.min(Math.max(((x + WIDTH_M / 2) / WIDTH_M) * (GRID - 1), 0), GRID - 1.001);
  const row = Math.min(Math.max(((z + HEIGHT_M / 2) / HEIGHT_M) * (GRID - 1), 0), GRID - 1.001);
  const ic = Math.floor(col);
  const ir = Math.floor(row);
  const fc = col - ic;
  const fr = row - ir;
  const h = (c: number, r: number) => heights[r * GRID + c] ?? 0;
  return (
    h(ic, ir) * (1 - fc) * (1 - fr) +
    h(ic + 1, ir) * fc * (1 - fr) +
    h(ic, ir + 1) * (1 - fc) * fr +
    h(ic + 1, ir + 1) * fc * fr
  );
}

/** Scene Y for a real elevation. */
export const yOf = (elevM: number) => (elevM - Y_BASE) * EXAG;
export const groundY = (x: number, z: number) => yOf(heightAt(x, z));

export const DIFF_LABEL: Record<Diff, string> = {
  green: "初级",
  blue: "中级",
  black: "高级",
  red: "专家/野雪",
  grey: "未分级",
};

export const DIFF_COLOR: Record<Diff, string> = {
  green: "#34c759",
  blue: "#007aff",
  black: "#1c1c1e",
  red: "#ff3b30",
  grey: "#8e8e93",
};

export interface SnowBand {
  label: string;
  elevationM: number;
  tempNowC: number | null;
  tempMinNext24C: number | null;
  tempMaxNext24C: number | null;
  windNowKmh: number | null;
  gustNowKmh: number | null;
  snowDepthCm: number | null;
  tomorrowTempC: number | null;
  tomorrowTempMinC: number | null;
  tomorrowTempMaxC: number | null;
  tomorrowWindKmh: number | null;
  tomorrowGustKmh: number | null;
}

/** Snow/weather snapshot shape (browser-direct Open-Meteo, see
 *  fetchSnowDirect below). Tomorrow fields describe BC tomorrow for the
 *  after-close 明日推荐； past accumulations may be null when a provider
 *  has no past series (UI shows — instead of inventing a number). */
export interface SnowData {
  freezingLevelNowM: number | null;
  freezingLevelIn24hM: number | null;
  snowfallPast24Cm: number | null;
  snowfallPast48Cm: number | null;
  snowfallPast72Cm: number | null;
  snowfallNext24Cm: number;
  /** Next-24h hourly snowfall, alpine band (BC hour + cm), chart series. */
  hourlySnowfallNext24: { hour: number; cm: number }[];
  rainPast24Mm: number | null;
  snowDepthAlpineCm: number | null;
  bands: SnowBand[];
  weatherCodeNow: number | null;
  cloudCoverNowPct: number | null;
  snowfallNowCmH: number | null;
  windDirectionNowDeg: number | null;
  tomorrowDate: string | null;
  tomorrowSnowfallCm: number | null;
  tomorrowRainMm: number | null;
  tomorrowFreezingLevelM: number | null;
  tomorrowWeatherCode: number | null;
  tomorrowCloudCoverPct: number | null;
  tomorrowSnowfallRateCmH: number | null;
  tomorrowEstimated: boolean;
  source: "open-meteo" | "met-norway" | "wttr-in" | "7timer";
}

/**
 * Live weather tiers driving the sky, fog, light and snowfall particles.
 * Classified from the alpine band's Open-Meteo weather_code (WMO), current
 * snowfall rate and cloud cover — never a manual toggle. Rain, drizzle,
 * fog and thunderstorms have no tier of their own and read as 阴天 (grey
 * sky, heavier fog), which is what they look like on the mountain.
 */
export type WeatherKind = "sunny" | "partly" | "overcast" | "snow" | "heavySnow";

export const WEATHER_LABEL: Record<WeatherKind, string> = {
  sunny: "晴天",
  partly: "多云",
  overcast: "阴天",
  snow: "雪天",
  heavySnow: "大雪",
};

export interface WeatherInfo {
  kind: WeatherKind;
  label: string;
  weatherCode: number | null;
  cloudCoverPct: number | null;
  snowfallCmH: number | null;
}

export function classifyWeather(snow: SnowData | null): WeatherInfo | null {
  if (!snow) return null;
  const code = snow.weatherCodeNow;
  const cloud = snow.cloudCoverNowPct;
  const rate = snow.snowfallNowCmH;
  if (code == null && cloud == null && rate == null) return null;
  // WMO snow codes: 71 slight / 73 moderate / 75 heavy snowfall,
  // 77 snow grains, 85 slight / 86 heavy snow showers.
  const snowCode = code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86;
  let kind: WeatherKind;
  if (snowCode || (rate != null && rate >= 0.1)) {
    kind = code === 75 || code === 86 || (rate != null && rate >= 1) ? "heavySnow" : "snow";
  } else if (
    code === 3 || // overcast
    code === 45 || code === 48 || // fog
    (code != null && code >= 51) || // drizzle / rain / showers / thunderstorm
    (cloud != null && cloud >= 80)
  ) {
    kind = "overcast";
  } else if (code === 2 || (cloud != null && cloud >= 30)) {
    kind = "partly";
  } else {
    kind = "sunny";
  }
  return { kind, label: WEATHER_LABEL[kind], weatherCode: code, cloudCoverPct: cloud, snowfallCmH: rate };
}

export interface LiftBoardEntry {
  name: string;
  status: "open" | "hold" | "closed" | "scheduled" | "unknown";
  /** Published wait minutes; 0 = explicit "no wait", null = unpublished. */
  waitMin: number | null;
}
export type LiftStatus = LiftBoardEntry["status"];

/**
 * OSM lift name -> official lift-board name(s), for the few that differ.
 * Showcase Quad (opened Dec 2026) replaced the Showcase T-Bar, which is
 * still the name on the board; T-Bar 2 is one of Whistler's paired T-Bars,
 * published as a single "T-Bars" entry. Lifts with no board entry at all
 * (magic carpets, the private Kadenwood Gondola) return null and render
 * dashed faded red like any not-open lift — the board publishes nothing
 * for them.
 */
const BOARD_ALIASES: Record<string, string[]> = {
  "Harmony 6 Express Chairlift": ["Harmony 6 Express"],
  "T-Bar 2": ["T-Bars"],
  "Showcase Quad": ["Showcase Quad", "Showcase Chair", "Showcase T-Bar"],
};

export function boardEntryFor(
  liftName: string,
  byName: Map<string, DisplayLiftEntry>,
): DisplayLiftEntry | null {
  for (const name of BOARD_ALIASES[liftName] ?? [liftName]) {
    const entry = byName.get(name);
    if (entry) return entry;
  }
  return null;
}

/** A board entry as displayed; inferredOpen marks an upper gondola
 *  segment shown open by the village-gondola rule below, not by the
 *  board itself (the detail sheet says so). */
export type DisplayLiftEntry = LiftBoardEntry & { inferredOpen?: boolean };

/**
 * Village gondola upper-segment rule (user rule, 2026-12-28): the
 * official board lags on the upper segment of the three segmented
 * village gondolas — Excalibur Gondola Upper sat on "hold" all day
 * 2026-12-27 and again 2026-12-28 morning while Epic and the mountain
 * itself had it running (lower open, queueing). A segmented gondola
 * runs as one lift, so when the Lower segment is open the Upper is
 * shown open too (solid line), matching Epic; when the Lower is not
 * open the Upper follows the board as published. Only these three
 * pairs — alpine chairs are never inferred. A board "closed" Upper
 * stays closed (a deliberate closure, not lag).
 */
const VILLAGE_GONDOLA_PAIRS: [lower: string, upper: string][] = [
  ["Excalibur Gondola Lower", "Excalibur Gondola Upper"],
  ["Whistler Village Gondola Lower", "Whistler Village Gondola Upper"],
  ["Blackcomb Gondola Lower", "Blackcomb Gondola Upper"],
];

export function applyVillageGondolaRule(
  entries: LiftBoardEntry[],
): Map<string, DisplayLiftEntry> {
  const byName = new Map<string, DisplayLiftEntry>();
  for (const entry of entries) byName.set(entry.name, entry);
  for (const [lowerName, upperName] of VILLAGE_GONDOLA_PAIRS) {
    const lower = byName.get(lowerName);
    const upper = byName.get(upperName);
    if (
      lower?.status === "open" &&
      upper &&
      (upper.status === "hold" || upper.status === "scheduled")
    ) {
      byName.set(upperName, { ...upper, status: "open", inferredOpen: true });
    }
  }
  return byName;
}


/**
 * Lift line colors, ski-map style (OpenSkiMap): every lift is a bold
 * line with a white casing so it reads instantly on white snow. Line
 * style + color carry status — solid red = confirmed open, dashed
 * amber = on hold (暂停， may reopen; distinct from closed), dashed
 * faded red = closed/scheduled or status not yet confirmed (first
 * open / refresh in flight / stale fallback). The name pill follows
 * the lift name with wait minutes when open, or 暂停/关闭/待开放 when
 * the board confirms not open; unconfirmed lifts claim nothing.
 */
export const LIFT_LINE_COLOR = "#d61f26";
export const LIFT_HOLD_COLOR = "#e8890c";

const ASPECT_BONUS: Record<string, number> = {
  北: 12, 东北: 10, 东: 6, 东南: 0, 南: -10, 西南: -8, 西: -3, 西北: 4,
};

/**
 * Snow-surface classes for the heatmap overlay. The heatmap is a
 * semi-transparent tint draped on the terrain UNDER the run ribbons and
 * lift cables, so difficulty colors and red lift lines stay readable —
 * it never recolors the runs themselves.
 */
export type SnowClass = "powder" | "ice" | "normal" | "bare";

export const SNOW_CLASSES: SnowClass[] = ["powder", "ice", "normal", "bare"];

export const SNOW_CLASS_LABEL: Record<SnowClass, string> = {
  powder: "粉雪",
  ice: "冰",
  normal: "普通",
  bare: "没雪",
};

export const SNOW_CLASS_COLOR: Record<SnowClass, string> = {
  powder: "#1fb6e8", // fresh-snow cyan
  ice: "#7a6ff0", // glaze violet-blue, distinct from powder cyan
  normal: "#8fb8dd", // packed-snow pale blue, kept faint
  bare: "#c99a5b", // exposed-ground tan
};

/** Heatmap opacity per class; 普通 stays faint so the base map dominates. */
export const SNOW_CLASS_ALPHA: Record<SnowClass, number> = {
  powder: 0.44,
  ice: 0.42,
  normal: 0.27,
  bare: 0.46,
};

/** Temperature at an elevation, interpolated between the model bands. */
function tempAtElev(elevM: number, snow: SnowData): number | null {
  const bands = snow.bands.filter((b) => b.tempNowC != null);
  if (!bands.length) return null;
  const first = bands[0]!;
  const last = bands[bands.length - 1]!;
  if (elevM <= first.elevationM) {
    return (first.tempNowC ?? 0) + ((first.elevationM - elevM) * 6.5) / 1000;
  }
  if (elevM >= last.elevationM) {
    return (last.tempNowC ?? 0) - ((elevM - last.elevationM) * 6.5) / 1000;
  }
  for (let i = 0; i < bands.length - 1; i++) {
    const a = bands[i]!;
    const b = bands[i + 1]!;
    if (elevM >= a.elevationM && elevM <= b.elevationM) {
      const t = (elevM - a.elevationM) / Math.max(1, b.elevationM - a.elevationM);
      return (a.tempNowC ?? 0) + ((b.tempNowC ?? 0) - (a.tempNowC ?? 0)) * t;
    }
  }
  return last.tempNowC;
}

/** Model snow depth (cm) at an elevation, interpolated between bands. */
function depthAtElev(elevM: number, snow: SnowData): number | null {
  const bands = snow.bands.filter((b) => b.snowDepthCm != null);
  if (!bands.length) return snow.snowDepthAlpineCm;
  const first = bands[0]!;
  const last = bands[bands.length - 1]!;
  if (elevM <= first.elevationM) return first.snowDepthCm;
  if (elevM >= last.elevationM) return last.snowDepthCm;
  for (let i = 0; i < bands.length - 1; i++) {
    const a = bands[i]!;
    const b = bands[i + 1]!;
    if (elevM >= a.elevationM && elevM <= b.elevationM) {
      const t = (elevM - a.elevationM) / Math.max(1, b.elevationM - a.elevationM);
      return (a.snowDepthCm ?? 0) + ((b.snowDepthCm ?? 0) - (a.snowDepthCm ?? 0)) * t;
    }
  }
  return last.snowDepthCm;
}

export interface SnowClassInput {
  elevM: number;
  /** -1 = fully north-facing (shaded), +1 = fully south-facing (sun). */
  sunExposure: number;
  /** tan(slope angle); ~0.55 ≈ 29°. */
  grad: number;
}

/**
 * Classify one spot into 粉雪 / 冰 / 普通 / 没雪 from the same model
 * inputs as the run score: elevation vs freezing level, recent snowfall,
 * rain, band temperature/depth, aspect and steepness. A model inference,
 * not an observed surface report — e.g. 粉雪 only appears when there is
 * actually recent snow high and cold enough to stay dry, and 没雪 only
 * where the modeled snowpack is thin or warm rain has stripped it.
 */
export function classifySnow(
  input: SnowClassInput,
  snow: SnowData,
): { cls: SnowClass; reason: string } {
  const { elevM, sunExposure, grad } = input;
  const fl = snow.freezingLevelNowM ?? 1400;
  // Past accumulations are null on the MET Norway fallback (forecast
  // only); classification treats unknown as no fresh snow, display
  // shows —.
  const fresh24 = snow.snowfallPast24Cm ?? 0;
  const fresh72 = snow.snowfallPast72Cm ?? 0;
  const rain = snow.rainPast24Mm ?? 0;
  const temp = tempAtElev(elevM, snow);
  const depth = depthAtElev(elevM, snow);

  // 没雪: modeled pack too thin to ski off-piste, or warm rain below the
  // freezing level has stripped the low mountain.
  if (depth != null && depth < 18 && elevM < 1100) {
    return { cls: "bare", reason: `模型雪深约 ${Math.round(depth)}cm，雪层太薄/露地` };
  }
  if (elevM < fl - 250 && temp != null && temp > 2.5 && rain > 2) {
    return { cls: "bare", reason: `海拔 ${Math.round(elevM)}m 远低于冻结线且降雨，低处无雪` };
  }

  // 粉雪: real recent snow, well above the freezing level, cold, and not
  // sun-baked south-facing (that crusts over into 普通).
  const powderSnow = fresh72 >= 12 || fresh24 >= 8;
  if (
    powderSnow &&
    elevM > fl + 450 &&
    (temp == null || temp < -2) &&
    sunExposure < (fresh72 >= 25 ? 0.65 : 0.45)
  ) {
    return {
      cls: "powder",
      reason: `近72h新雪 ${fresh72}cm 且海拔 ${Math.round(elevM)}m 远高于冻结线 ${Math.round(fl)}m，干粉雪`,
    };
  }

  // 冰: the melt/refreeze band around the freezing level (especially
  // after rain), or steep sun-facing faces scraped bare of fresh snow.
  if (elevM < fl + 180 && ((temp != null && temp > -1.5) || rain > 0.5)) {
    return {
      cls: "ice",
      reason: `海拔 ${Math.round(elevM)}m 在冻结线 ${Math.round(fl)}m 附近，融化再冻易结冰`,
    };
  }
  if (fresh72 < 6 && grad > 0.55 && sunExposure > 0.3) {
    return { cls: "ice", reason: "无明显新雪，陡峭向阳坡面易出冰面" };
  }
  if (temp != null && temp > 0.5 && elevM < fl + 100) {
    return { cls: "ice", reason: `气温 ${temp.toFixed(1)}°C 偏暖，雪面湿重/结冰风险` };
  }

  return {
    cls: "normal",
    reason: `海拔 ${Math.round(elevM)}m 有存雪但无新鲜粉雪，以压雪/普通雪面为主`,
  };
}

export interface RunScore {
  score: number;
  label: string;
  snowClass: SnowClass;
  factors: string[];
}

/**
 * Snow-quality inference per run: elevation vs freezing level, aspect
 * (sun exposure), recent snowfall, rain, and grooming reliability.
 * A model estimate, not an observed surface report.
 */
export function scoreRun(run: Run, snow: SnowData): RunScore {
  const mid = (run.top + run.bot) / 2;
  const fl = snow.freezingLevelNowM ?? 1400;
  const factors: string[] = [];
  let score = 50;

  const elevDelta = mid - fl;
  score += Math.max(-28, Math.min(22, elevDelta / 12));
  if (elevDelta > 250) factors.push(`中段海拔 ${Math.round(mid)}m，明显高于冻结线 ${Math.round(fl)}m，雪质干`);
  else if (elevDelta < -250) factors.push(`中段海拔 ${Math.round(mid)}m，低于冻结线 ${Math.round(fl)}m，湿雪/冰面风险`);
  else factors.push(`中段海拔 ${Math.round(mid)}m，接近冻结线 ${Math.round(fl)}m，雪质过渡带`);

  const aspectBonus = ASPECT_BONUS[run.aspect] ?? 0;
  score += aspectBonus;
  if (aspectBonus >= 6) factors.push(`${run.aspect}坡向，背阴存雪`);
  else if (aspectBonus <= -8) factors.push(`${run.aspect}坡向，日照融化明显`);

  const fresh = snow.snowfallPast72Cm ?? 0;
  const powder = Math.min(fresh / 40, 1);
  if (mid > fl) {
    score += powder * 16;
    if (fresh >= 15) factors.push(`近72小时新雪 ${fresh}cm，高海拔有粉雪`);
  } else if (fresh >= 15) {
    score -= powder * 6;
    factors.push(`新雪 ${fresh}cm 但海拔偏低，雪偏湿重`);
  }
  const rain24 = snow.rainPast24Mm ?? 0;
  if (rain24 > 2 && mid < fl) {
    score -= 12;
    factors.push(`近24小时降雨 ${rain24}mm，低海拔雪面受损`);
  }
  if (fresh < 8) {
    if (run.diff === "green" || run.diff === "blue") {
      score += 6;
      factors.push("无明显新雪，压雪道面最可靠");
    } else if (run.diff === "black" || run.diff === "red") {
      score -= 6;
      factors.push("无明显新雪，陡坡易出冰面和蘑菇包");
    }
  }
  const alpineTemp = snow.bands[2]?.tempNowC;
  if (alpineTemp != null && alpineTemp > 1 && mid > 1800) {
    score -= 8;
    factors.push(`高山气温 ${alpineTemp.toFixed(1)}°C 偏暖，雪面变软`);
  }

  const clamped = Math.round(Math.max(5, Math.min(97, score)));
  const label = clamped >= 78 ? "极佳" : clamped >= 62 ? "好" : clamped >= 45 ? "一般" : "差";
  // Heatmap class at the run's mid-elevation; aspectDeg 0=北, 180=南.
  const sunExposure = -Math.cos((run.aspectDeg * Math.PI) / 180);
  const { cls, reason } = classifySnow(
    { elevM: mid, sunExposure, grad: Math.tan((run.pitch * Math.PI) / 180) },
    snow,
  );
  factors.unshift(`雪况分类：${SNOW_CLASS_LABEL[cls]}（${reason}）`);
  return { score: clamped, label, snowClass: cls, factors };
}

/** Deterministic verdict from the numbers, in Chinese. */
export function snowVerdict(snow: SnowData): string {
  const fl = snow.freezingLevelNowM;
  const fresh72 = snow.snowfallPast72Cm;
  const next24 = snow.snowfallNext24Cm;
  const parts: string[] = [];
  if (fl != null) {
    if (fl < 900) parts.push(`冻结线 ${Math.round(fl)}m，全山都在雪线以上`);
    else if (fl < 1500) parts.push(`冻结线 ${Math.round(fl)}m，山腰以上雪质干，村庄附近偏湿`);
    else if (fl < 2000) parts.push(`冻结线 ${Math.round(fl)}m 偏高，好雪在高山碗和北坡，低海拔湿重`);
    else parts.push(`冻结线 ${Math.round(fl)}m 很高，低海拔以雨/湿雪为主，往高处走`);
  }
  if (fresh72 == null) parts.push("近72小时新雪暂缺（备用气象源只有预报）");
  else if (fresh72 >= 40) parts.push(`近72小时新雪 ${fresh72}cm，粉雪条件强`);
  else if (fresh72 >= 15) parts.push(`近72小时新雪 ${fresh72}cm，高海拔有新鲜雪面`);
  else if (fresh72 >= 3) parts.push(`近72小时新雪 ${fresh72}cm，雪面以压雪和存雪为主`);
  else parts.push("近72小时基本无新雪，压雪道和北坡存雪最可靠");
  if (next24 >= 10) parts.push(`未来24小时预报再下 ${next24}cm`);
  else if (next24 >= 2) parts.push(`未来24小时预报小雪 ${next24}cm`);
  return parts.join("；") + "。";
}

/**
 * Which day the recommendation is for. The resort closes at 15:30 BC
 * time; from 15:30 BC until midnight the pick is 明日推荐 (scored from
 * tomorrow's forecast, lift/queue terms neutral — tomorrow's lift status
 * isn't published yet), and from midnight through 15:29 BC it is 今日推荐
 * — forecast-scored with neutral lift/queue terms before lifts open
 * (preOpenScoring below), live once opening is underway. BC time, never
 * the phone's local time: BC is on
 * permanent daylight time (UTC-7 year-round), so a fixed UTC-7 offset is
 * the BC wall clock — no PST fallback, no device timezone.
 */
export type RecMode = "today" | "tomorrow";

export interface RecModeInfo {
  mode: RecMode;
  /** BC calendar date today, YYYY-MM-DD. */
  bcDate: string;
  /** BC calendar date tomorrow, YYYY-MM-DD. */
  tomorrowDate: string;
  /** Minutes since BC midnight. */
  bcMinutes: number;
}

const BC_OFFSET_MS = -7 * 60 * 60 * 1000; // permanent DST
export const RESORT_CLOSE_MINUTES = 15 * 60 + 30;
/** Gondolas start ~08:30 BC, alpine lifts ~09:00. */
export const RESORT_OPEN_MINUTES = 8 * 60 + 30;
/** Pre-open forecast scoring never extends past 09:00 BC: still all
 *  closed then is a real closure day and scores live (tanked). */
export const PREOPEN_END_MINUTES = 9 * 60;

/**
 * Pre-open 今日推荐: before lifts open the board reads all-closed, and
 * scoring that live tanked both mountains (2026-12-28 06:09 BC: 今日
 * score 4.7 purely because 缆车可达性 35% scored 0 pre-opening). So
 * until opening is underway the pick scores like 明日 mode but for
 * today — forecast snow/wind/terrain, lift-access and queue terms
 * neutral, note 缆车未开/未公布. Opening underway = at least half the
 * board lifts open (gondola segments alone are ~8 of 28 entries, so
 * "first lift open" would flip live while the alpine is still shut
 * and re-tank the score). Rules:
 * - BC >= 15:30: 明日 mode, never pre-open.
 * - BC < 08:30: pre-open unless half the board is already open
 *   (early upload); no board needed — forecast only.
 * - 08:30-08:59: pre-open only while a fresh board shows opening not
 *   yet underway (delayed opening); board unavailable => not
 *   pre-open, the live fresh-board rule applies (no score).
 * - BC >= 09:00: live, even if everything is still closed.
 */
export function preOpenScoring(args: {
  bcMinutes: number;
  /** Fresh board entries, or null when no fresh board response. */
  board: LiftBoardEntry[] | null;
}): boolean {
  const { bcMinutes, board } = args;
  if (bcMinutes >= RESORT_CLOSE_MINUTES || bcMinutes >= PREOPEN_END_MINUTES) {
    return false;
  }
  const openingUnderway =
    board != null &&
    board.length > 0 &&
    board.filter((e) => e.status === "open").length * 2 >= board.length;
  if (openingUnderway) return false;
  if (bcMinutes < RESORT_OPEN_MINUTES) return true;
  return board != null && board.length > 0;
}

export function bcRecMode(nowMs: number): RecModeInfo {
  const bc = new Date(nowMs + BC_OFFSET_MS);
  const pad = (v: number) => String(v).padStart(2, "0");
  const bcDate = `${bc.getUTCFullYear()}-${pad(bc.getUTCMonth() + 1)}-${pad(bc.getUTCDate())}`;
  const tomorrow = new Date(
    Date.UTC(bc.getUTCFullYear(), bc.getUTCMonth(), bc.getUTCDate() + 1),
  );
  const tomorrowDate = `${tomorrow.getUTCFullYear()}-${pad(tomorrow.getUTCMonth() + 1)}-${pad(tomorrow.getUTCDate())}`;
  const bcMinutes = bc.getUTCHours() * 60 + bc.getUTCMinutes();
  return {
    mode: bcMinutes >= RESORT_CLOSE_MINUTES ? "tomorrow" : "today",
    bcDate,
    tomorrowDate,
    bcMinutes,
  };
}

/**
 * Tomorrow's forecast recast as a SnowData, so the same run scoring /
 * snow classification / icy index run on tomorrow's conditions: freezing
 * level, temperature and wind are tomorrow daytime (08:00–15:00 BC)
 * values, "recent" snowfall is tonight-through-tomorrow-afternoon
 * forecast accumulation, rain is that window's forecast rain. Null when
 * the payload has no tomorrow forecast (pre-tomorrow snapshot).
 */
export function tomorrowSnowData(snow: SnowData): SnowData | null {
  if (snow.tomorrowDate == null || snow.tomorrowSnowfallCm == null) return null;
  const fresh = snow.tomorrowSnowfallCm;
  return {
    ...snow,
    freezingLevelNowM: snow.tomorrowFreezingLevelM,
    freezingLevelIn24hM: snow.tomorrowFreezingLevelM,
    snowfallPast24Cm: fresh,
    snowfallPast48Cm: (snow.snowfallPast48Cm ?? snow.snowfallPast24Cm ?? 0) + fresh,
    snowfallPast72Cm: (snow.snowfallPast72Cm ?? 0) + fresh,
    snowfallNext24Cm: fresh,
    rainPast24Mm: snow.tomorrowRainMm ?? 0,
    snowDepthAlpineCm:
      snow.snowDepthAlpineCm != null ? snow.snowDepthAlpineCm + fresh : null,
    bands: snow.bands.map((b) => ({
      ...b,
      tempNowC: b.tomorrowTempC ?? b.tempNowC,
      tempMinNext24C: b.tomorrowTempMinC ?? b.tempMinNext24C,
      tempMaxNext24C: b.tomorrowTempMaxC ?? b.tempMaxNext24C,
      windNowKmh: b.tomorrowWindKmh ?? b.windNowKmh,
      gustNowKmh: b.tomorrowGustKmh ?? b.gustNowKmh,
      snowDepthCm: b.snowDepthCm != null ? b.snowDepthCm + fresh : null,
    })),
    weatherCodeNow: snow.tomorrowWeatherCode,
    cloudCoverNowPct: snow.tomorrowCloudCoverPct,
    snowfallNowCmH: snow.tomorrowSnowfallRateCmH,
  };
}

/**
 * A snapshot only drives the weather tier and the 今日/明日推荐 when it
 * carries the weather, past-48h and tomorrow-forecast fields. Older
 * snapshots (e.g. the one baked into a public share copy at sync time)
 * lack them, and if that copy's server fetch keeps failing the panels
 * silently lose the weather tier and the recommendation — exactly what
 * the user saw on the share link 2026-12-26 evening.
 */
export function snowDataComplete(snow: SnowData | null): boolean {
  // Past-48h is deliberately not required: the server's MET Norway
  // fallback (what the share copy gets when Open-Meteo refuses its
  // egress IP) has no past series, and it must still count as usable —
  // otherwise the page would sit in 更新中 forever despite having a
  // full tomorrow forecast. Old-format snapshots lack the tomorrow
  // fields and still fail this.
  return (
    snow != null &&
    (snow.weatherCodeNow != null || snow.cloudCoverNowPct != null) &&
    snow.tomorrowDate != null &&
    snow.tomorrowSnowfallCm != null
  );
}

interface DirectHourly {
  time: string[];
  temperature_2m: (number | null)[];
  snowfall: (number | null)[];
  rain: (number | null)[];
  freezing_level_height: (number | null)[];
  wind_speed_10m: (number | null)[];
  wind_gusts_10m: (number | null)[];
  snow_depth: (number | null)[];
  weather_code: (number | null)[];
  cloud_cover: (number | null)[];
  wind_direction_10m: (number | null)[];
}

const DIRECT_BANDS = [
  { label: "村庄", elevationM: 675 },
  { label: "山腰", elevationM: 1500 },
  { label: "高山", elevationM: 2180 },
] as const;

/**
 * Browser-direct Open-Meteo fetch — the weather path for this static
 * GitHub Pages build. Open-Meteo serves `access-control-allow-origin: *`,
 * so the page fetches the forecast itself on open and on its refresh
 * timers; no server or background job is involved. One multi-location
 * request for all three elevation bands.
 */
export async function fetchSnowDirect(): Promise<SnowData> {
  const lats = DIRECT_BANDS.map(() => "50.08").join(",");
  const lons = DIRECT_BANDS.map(() => "-122.93").join(",");
  const elevs = DIRECT_BANDS.map((b) => b.elevationM).join(",");
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&elevation=${elevs}` +
    "&hourly=temperature_2m,snowfall,rain,freezing_level_height,wind_speed_10m,wind_gusts_10m,snow_depth,weather_code,cloud_cover,wind_direction_10m" +
    "&past_days=3&forecast_days=3&timezone=America%2FVancouver";
  // Manual timeout instead of AbortSignal.timeout (older Safari lacks it,
  // which would make every direct attempt throw before fetching).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let list: { hourly?: DirectHourly; utc_offset_seconds?: number }[];
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const json = (await res.json()) as
      | { hourly?: DirectHourly; utc_offset_seconds?: number }
      | { hourly?: DirectHourly; utc_offset_seconds?: number }[];
    list = Array.isArray(json) ? json : [json];
  } finally {
    clearTimeout(timer);
  }
  if (list.length < DIRECT_BANDS.length || list.some((x) => !x.hourly?.time?.length)) {
    throw new Error("Open-Meteo returned incomplete band data");
  }
  const fetched = list.map((x) => ({
    hourly: x.hourly as DirectHourly,
    utcOffsetSeconds: x.utc_offset_seconds ?? -7 * 3600,
  }));
  const hourly = fetched.map((f) => f.hourly);
  const ref = hourly[hourly.length - 1];
  if (!ref) throw new Error("No band data");
  // Current wall-clock hour in the API's own local time (its reported UTC
  // offset), matched against its local ISO times — same as the server.
  const local = new Date(
    Date.now() + (fetched[fetched.length - 1]?.utcOffsetSeconds ?? -7 * 3600) * 1000,
  );
  const pad = (v: number) => String(v).padStart(2, "0");
  const nowKey =
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}`;
  let idx = 0;
  for (let i = 0; i < ref.time.length; i++) {
    if ((ref.time[i] ?? "") <= nowKey) idx = i;
  }
  const todayKey = (ref.time[idx] ?? "").slice(0, 10);
  const [ty = 1970, tm = 1, td = 1] = todayKey.split("-").map(Number);
  const tomorrowKey = new Date(Date.UTC(ty, tm - 1, td + 1)).toISOString().slice(0, 10);
  const accumIndices: number[] = [];
  const daytimeIndices: number[] = [];
  ref.time.forEach((t, i) => {
    const date = t.slice(0, 10);
    const hour = Number(t.slice(11, 13));
    if ((date === todayKey && hour >= 16) || (date === tomorrowKey && hour <= 15)) {
      accumIndices.push(i);
    }
    if (date === tomorrowKey && hour >= 8 && hour <= 15) daytimeIndices.push(i);
  });
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const sumRange = (values: (number | null)[], from: number, to: number): number => {
    let total = 0;
    for (let i = Math.max(0, from); i <= Math.min(values.length - 1, to); i++) {
      total += values[i] ?? 0;
    }
    return round1(total);
  };
  const pick = (values: (number | null)[], indices: number[]) =>
    indices.map((i) => values[i]).filter((v): v is number => v != null);
  const avgAt = (values: (number | null)[], indices: number[]): number | null => {
    const p = pick(values, indices);
    return p.length ? round1(p.reduce((s, v) => s + v, 0) / p.length) : null;
  };
  const maxAt = (values: (number | null)[], indices: number[]): number | null => {
    const p = pick(values, indices);
    return p.length ? Math.max(...p) : null;
  };
  const minAt = (values: (number | null)[], indices: number[]): number | null => {
    const p = pick(values, indices);
    return p.length ? Math.min(...p) : null;
  };
  const bands = DIRECT_BANDS.map((band, i) => {
    const h = hourly[i];
    const temps = (h?.temperature_2m ?? [])
      .slice(idx, idx + 25)
      .filter((v): v is number => v != null);
    return {
      label: band.label,
      elevationM: band.elevationM,
      tempNowC: h?.temperature_2m[idx] ?? null,
      tempMinNext24C: temps.length ? Math.min(...temps) : null,
      tempMaxNext24C: temps.length ? Math.max(...temps) : null,
      windNowKmh: h?.wind_speed_10m[idx] ?? null,
      gustNowKmh: h?.wind_gusts_10m[idx] ?? null,
      snowDepthCm:
        h?.snow_depth[idx] != null ? Math.round((h.snow_depth[idx] ?? 0) * 100) : null,
      tomorrowTempC: h ? avgAt(h.temperature_2m, daytimeIndices) : null,
      tomorrowTempMinC: h ? minAt(h.temperature_2m, daytimeIndices) : null,
      tomorrowTempMaxC: h ? maxAt(h.temperature_2m, daytimeIndices) : null,
      tomorrowWindKmh: h ? avgAt(h.wind_speed_10m, daytimeIndices) : null,
      tomorrowGustKmh: h ? maxAt(h.wind_gusts_10m, daytimeIndices) : null,
    };
  });
  const depth = ref.snow_depth[idx];
  return {
    freezingLevelNowM: ref.freezing_level_height[idx] ?? null,
    freezingLevelIn24hM: ref.freezing_level_height[idx + 24] ?? null,
    snowfallPast24Cm: sumRange(ref.snowfall, idx - 23, idx),
    snowfallPast48Cm: sumRange(ref.snowfall, idx - 47, idx),
    snowfallPast72Cm: sumRange(ref.snowfall, idx - 71, idx),
    snowfallNext24Cm: sumRange(ref.snowfall, idx + 1, idx + 24),
    // Next-24h hourly snowfall (alpine band, BC hour stamps) for the
    // snow panel's bar chart; same window as snowfallNext24Cm.
    hourlySnowfallNext24: Array.from({ length: 24 }, (_, k) => {
      const i = idx + 1 + k;
      return {
        hour: Number((ref.time[i] ?? "").slice(11, 13)) || 0,
        cm: Math.round((ref.snowfall[i] ?? 0) * 100) / 100,
      };
    }),
    rainPast24Mm: sumRange(ref.rain, idx - 23, idx),
    snowDepthAlpineCm: depth != null ? Math.round(depth * 100) : null,
    bands,
    weatherCodeNow: ref.weather_code[idx] ?? null,
    cloudCoverNowPct: ref.cloud_cover[idx] ?? null,
    snowfallNowCmH: ref.snowfall[idx] ?? null,
    windDirectionNowDeg: ref.wind_direction_10m[idx] ?? null,
    tomorrowDate: tomorrowKey,
    tomorrowSnowfallCm: round1(accumIndices.reduce((s, i) => s + (ref.snowfall[i] ?? 0), 0)),
    tomorrowRainMm: round1(accumIndices.reduce((s, i) => s + (ref.rain[i] ?? 0), 0)),
    tomorrowFreezingLevelM: avgAt(ref.freezing_level_height, daytimeIndices),
    tomorrowWeatherCode: (() => {
      let best: number | null = null;
      let bestRate = -1;
      for (const i of daytimeIndices) {
        const rate = ref.snowfall[i] ?? 0;
        if (rate > bestRate) {
          bestRate = rate;
          best = ref.weather_code[i] ?? null;
        }
      }
      return best;
    })(),
    tomorrowCloudCoverPct: avgAt(ref.cloud_cover, daytimeIndices),
    tomorrowSnowfallRateCmH: avgAt(ref.snowfall, daytimeIndices),
    tomorrowEstimated: false,
    source: "open-meteo",
  };
}

/**
 * 今日/明日推荐：Whistler vs Blackcomb. 今日 live (opening underway
 * through 15:29 BC) is scored from live inputs only —
 * lift-board status/waits (fresh board required; while status is loading
 * or stale there is no recommendation, same conservative rule as the
 * cable styling), Open-Meteo snow/weather, and the baked run/lift
 * geometry. Weights: 缆车可达性 35% / 排队 20% / 雪质 25% / 风和能见度
 * 10% / 地形 10% (fixed neutral basis: total graded run length per
 * mountain, no skill-level picker — removed 2026-12-26 at user's
 * request). Display
 * is one row of 10-point scores with one decimal, higher score in blue,
 * and the higher mountain is named outright as 今日选择 (2026-12-26
 * simplification at user's request — no component bars, no 两边接近
 * hedge; only an exact tie reads 两边接近). 明日 (BC 15:30–24:00, resort
 * closed) scores the same weights on tomorrow's forecast instead
 * (tomorrowSnowData), with 缆车可达性/排队 at neutral values for both
 * mountains — tomorrow's lift status and queues aren't published, and
 * the closed evening board must not tank both scores — and no route.
 * Pre-open 今日 (preOpenScoring: BC before opening is underway, capped
 * 09:00) scores the same neutral way on today's forecast instead of
 * the all-closed early board, with a 缆车未开/未公布 note; once half
 * the board is open (or 09:00) it switches to live scoring.
 *
 * User's on-mountain experience (2026-12-26): on a particularly icy day
 * Whistler is the better mountain (groomed runs and terrain are friendlier
 * when it's icy), so the snow-quality term carries an icy-day Whistler
 * bonus scaled by an icy index (ice-class run share + freezing level +
 * melt/refreeze signals). And when Whistler wins but the Whistler Village
 * Gondola queue is much longer than Excalibur's, the suggested route is
 * up Blackcomb first, then Peak 2 Peak across — route only, the scores
 * themselves don't change.
 */
export type MountainId = "whistler" | "blackcomb";
export const MOUNTAIN_LABEL: Record<MountainId, string> = {
  whistler: "Whistler",
  blackcomb: "Blackcomb",
};

/** Key lifts per mountain with importance weights (Peak 2 Peak is the
 *  shared connector and magic carpets/Kadenwood aren't on the board, so
 *  none of them count toward either mountain). */
const MOUNTAIN_LIFTS: Record<MountainId, Record<string, number>> = {
  whistler: {
    "Whistler Village Gondola Lower": 3,
    "Whistler Village Gondola Upper": 3,
    "Creekside Gondola": 2,
    "Garbanzo Express": 2,
    "Big Red Express": 2,
    "Emerald 6 Express": 2,
    "Harmony 6 Express Chairlift": 3,
    "Symphony Express": 2.5,
    "Peak Express": 3,
    "T-Bar 2": 1.5,
    "Franz's Chair": 1,
    "Olympic Chair": 0.5,
  },
  blackcomb: {
    "Blackcomb Gondola Lower": 3,
    "Blackcomb Gondola Upper": 3,
    "Excalibur Gondola Lower": 1.5,
    "Excalibur Gondola Upper": 1.5,
    "Excelerator Express": 2,
    "Jersey Cream Express": 2,
    "Catskinner Express": 1.5,
    "Crystal Ridge Express": 2.5,
    "Glacier Express": 2.5,
    "7th Heaven Express": 3,
    "Showcase Quad": 2,
    "Magic Chair": 0.5,
    "Fitzsimmons Express": 1,
  },
};

/** Run -> mountain by centroid distance to the two summits (checked
 *  against known runs on both sides; the creek valley between them is
 *  the natural split). */
const RUN_MOUNTAIN: MountainId[] = RUNS.map((run) => {
  let x = 0;
  let z = 0;
  for (const [px, pz] of run.pts) {
    x += px;
    z += pz;
  }
  const n = Math.max(1, run.pts.length);
  x /= n;
  z /= n;
  const dw = (x + 2997) ** 2 + (z - 2303) ** 2; // Whistler Mountain summit
  const db = (x - 3155) ** 2 + (z + 154) ** 2; // Blackcomb Peak
  return dw <= db ? "whistler" : "blackcomb";
});

/** Total graded run length (m) per mountain, from baked run
 *  difficulty/length; every graded difficulty counts equally (fixed
 *  neutral terrain basis), ungraded (grey) segments don't count. */
const TERRAIN_LEN: Record<MountainId, number> = { whistler: 0, blackcomb: 0 };
RUNS.forEach((run, i) => {
  if (run.diff === "grey") return;
  TERRAIN_LEN[RUN_MOUNTAIN[i] ?? "whistler"] += run.len;
});

const clamp100 = (v: number) => Math.max(0, Math.min(100, v));

export interface Recommendation {
  /** Which day this pick is for （今日 live / 明日 forecast). */
  mode: RecMode;
  /** 10-point scores with one decimal (e.g. 8.5). */
  totals: Record<MountainId, number>;
  /** Higher-scoring mountain; null only on an exact tie. */
  winner: MountainId | null;
  headline: string;
  reasons: string[];
  /** 明日 / pre-open 今日 only: why lift/queue terms are neutral.
   *  Null for live 今日. */
  note: string | null;
  /** True when this 今日 pick is pre-open forecast scoring (lifts not
   *  open yet, neutral lift/queue terms). Always false for 明日. */
  preOpen: boolean;
  /** Suggested way up when Whistler wins but its village gondola queue
   *  is much longer than Excalibur's: up Blackcomb, then Peak 2 Peak
   *  across. Null when that doesn't apply (incl. Peak 2 Peak not open). */
  route: string | null;
}

export function recommendMountain(args: {
  snow: SnowData;
  scores: RunScore[];
  /** Board entry per OSM lift, indexed like LIFTS; only pass entries
   *  from a fresh board response. Ignored in 明日 mode. */
  liftEntries: (LiftBoardEntry | null)[];
  /** "today" (default) scores live inputs; "tomorrow" expects `snow` /
   *  `scores` built from tomorrowSnowData and uses neutral lift/queue
   *  terms. */
  mode?: RecMode;
  /** Pre-open 今日 (see preOpenScoring): today's forecast with neutral
   *  lift/queue terms, like 明日 but labelled 今日. Ignored for 明日. */
  preOpen?: boolean;
}): Recommendation {
  const { snow, scores, liftEntries } = args;
  const mode: RecMode = args.mode ?? "today";
  const tomorrow = mode === "tomorrow";
  const preOpen = !tomorrow && (args.preOpen ?? false);
  /** Lift/queue terms neutral (status unpublished / lifts not open). */
  const neutralLifts = tomorrow || preOpen;
  const dayLabel = tomorrow ? "明日" : "今日";
  const entryByLift = new Map<string, LiftBoardEntry | null>();
  LIFTS.forEach((lift, i) => entryByLift.set(lift.name, liftEntries[i] ?? null));
  const liftByName = new Map(LIFTS.map((l) => [l.name, l]));

  const statusValue = (s: LiftStatus | undefined) =>
    s === "open" ? 1 : s === "hold" ? 0.35 : s === "scheduled" ? 0.2 : 0;

  interface MountainCalc {
    access: number;
    queue: number;
    snowQ: number;
    windVis: number;
    terrain: number;
    alpineOpen: number;
    alpineTotal: number;
    alpineHold: number;
    gondolaWait: number | null;
    avgWait: number | null;
  }

  const weather = classifyWeather(snow);
  const alpineBand = snow.bands[2];
  const wind = alpineBand?.windNowKmh ?? 0;
  const gust = alpineBand?.gustNowKmh ?? wind;
  const visPenalty =
    weather?.kind === "heavySnow" ? 18
    : weather?.kind === "snow" ? 10
    : weather?.kind === "overcast" ? 6
    : weather?.kind === "partly" ? 2
    : 0;
  const windBase = clamp100(
    100 - Math.max(0, wind - 15) * 1.2 - Math.max(0, gust - 40) * 0.5 - visPenalty,
  );

  // Icy-day index (0–1) for the Whistler bonus: mostly the length-weighted
  // share of graded runs classified 冰 by the same model as the heatmap,
  // corroborated by a high freezing level and melt/refreeze signals (rain
  // in the past 24h, or band temperatures crossing 0°C with little fresh
  // snow). Calibrated against classifySnow: powder day ≈ 0, cold no-fresh
  // ≈ 0.1, mild ≈ 0.4, rain/refreeze ice day ≈ 0.85–1.
  let gradedLen = 0;
  let iceLen = 0;
  RUNS.forEach((run, i) => {
    if (run.diff === "grey") return;
    gradedLen += run.len;
    if (scores[i]?.snowClass === "ice") iceLen += run.len;
  });
  const iceShare = gradedLen > 0 ? iceLen / gradedLen : 0;
  const flNow = snow.freezingLevelNowM;
  const flFactor = flNow != null ? Math.max(0, Math.min(1, (flNow - 1300) / 600)) : 0;
  const crossesZero =
    (snow.snowfallPast72Cm ?? 999) < 8 &&
    snow.bands.some(
      (b) =>
        b.tempMaxNext24C != null && b.tempMaxNext24C > 0 &&
        b.tempMinNext24C != null && b.tempMinNext24C < 0,
    );
  const meltFreeze = Math.max(
    Math.min(1, (snow.rainPast24Mm ?? 0) / 4),
    crossesZero ? 0.6 : 0,
  );
  const icyIndex =
    0.55 * Math.max(0, Math.min(1, (iceShare - 0.15) / 0.45)) +
    0.25 * flFactor +
    0.2 * meltFreeze;
  // Bonus points added to Whistler's snow-quality term (which weighs 25%,
  // so the full bonus is worth ~0.7 on the 10-point score — enough to tip
  // an icy day to Whistler, not enough to override closed lifts).
  const icyBonus =
    icyIndex <= 0.35 ? 0 : ((icyIndex - 0.35) / 0.65) * 28;

  const calc = (m: MountainId): MountainCalc => {
    const lifts = MOUNTAIN_LIFTS[m];
    let wSum = 0;
    let accessSum = 0;
    let waitWSum = 0;
    let waitSum = 0;
    let alpineOpen = 0;
    let alpineTotal = 0;
    let alpineHoldW = 0;
    let alpineW = 0;
    for (const [name, w] of Object.entries(lifts)) {
      const entry = entryByLift.get(name) ?? null;
      const lift = liftByName.get(name);
      wSum += w;
      accessSum += w * statusValue(entry?.status);
      if (entry?.status === "open") {
        if (entry.waitMin != null) {
          waitWSum += w;
          waitSum += w * entry.waitMin;
        }
      }
      if (lift && lift.top >= 1950) {
        alpineTotal++;
        alpineW += w;
        if (entry?.status === "open") alpineOpen++;
        if (entry?.status === "hold") alpineHoldW += w;
      }
    }
    const gondolaName =
      m === "whistler" ? "Whistler Village Gondola Lower" : "Blackcomb Gondola Lower";
    const gondola = entryByLift.get(gondolaName) ?? null;
    const avgWait = waitWSum > 0 ? waitSum / waitWSum : null;
    // No published waits on this mountain: neutral 65, same for both
    // mountains, disclosed in the reasons — never an estimated wait.
    // (A closed mountain is already penalized under 缆车可达性.)
    const queue = avgWait != null ? clamp100(100 - avgWait * 3.2) : 65;

    // Snow quality: length-weighted run snow scores on this mountain.
    let lenSum = 0;
    let scoreSum = 0;
    RUNS.forEach((run, i) => {
      if (RUN_MOUNTAIN[i] !== m || run.diff === "grey") return;
      lenSum += run.len;
      scoreSum += run.len * (scores[i]?.score ?? 50);
    });
    const snowQ = clamp100(
      (lenSum > 0 ? scoreSum / lenSum : 50) + (m === "whistler" ? icyBonus : 0),
    );

    const holdPenalty = alpineW > 0 ? (alpineHoldW / alpineW) * 25 : 0;
    const terrainMax = Math.max(TERRAIN_LEN.whistler, TERRAIN_LEN.blackcomb, 1);
    if (neutralLifts) {
      // Tomorrow's / pre-open lift status and queues aren't published
      // yet: neutral access (85, a normal open day) and queue (65,
      // same neutral as an unpublished wait) for both mountains, so
      // the pick turns on forecast snow/wind/terrain only and the
      // all-closed early/evening board can't tank the score.
      // Disclosed in the note.
      return {
        access: 85,
        queue: 65,
        snowQ,
        windVis: clamp100(windBase),
        terrain: 45 + 50 * (TERRAIN_LEN[m] / terrainMax),
        alpineOpen: 0,
        alpineTotal,
        alpineHold: 0,
        gondolaWait: null,
        avgWait: null,
      };
    }
    return {
      access: wSum > 0 ? (accessSum / wSum) * 100 : 0,
      queue,
      snowQ,
      windVis: clamp100(windBase - holdPenalty),
      terrain: 45 + 50 * (TERRAIN_LEN[m] / terrainMax),
      alpineOpen,
      alpineTotal,
      alpineHold: alpineHoldW,
      gondolaWait:
        gondola?.status === "open" && gondola.waitMin != null ? gondola.waitMin : null,
      avgWait,
    };
  };

  const w = calc("whistler");
  const b = calc("blackcomb");
  const rawTotal = (c: MountainCalc) =>
    clamp100(c.access * 0.35 + c.queue * 0.2 + c.snowQ * 0.25 + c.windVis * 0.1 + c.terrain * 0.1);
  const raw = { whistler: rawTotal(w), blackcomb: rawTotal(b) };
  // 10-point display with one decimal; the pick follows the raw score so
  // there is always a 今日/明日选择 even when both round to the same decimal.
  const totals: Record<MountainId, number> = {
    whistler: Math.round(raw.whistler) / 10,
    blackcomb: Math.round(raw.blackcomb) / 10,
  };
  const winner: MountainId | null =
    raw.blackcomb === raw.whistler ? null : raw.blackcomb > raw.whistler ? "blackcomb" : "whistler";
  const headline = winner
    ? `${dayLabel}选择：${MOUNTAIN_LABEL[winner]}`
    : `${dayLabel}选择：两边接近`;

  // Reasons, strongest signal first, always three.
  const reasons: { weight: number; text: string }[] = [];
  const alpineText = (c: MountainCalc) => `${c.alpineOpen}/${c.alpineTotal}`;
  if (b.alpineOpen !== w.alpineOpen || Math.abs(b.access - w.access) >= 12) {
    const better = b.access >= w.access ? "blackcomb" : "whistler";
    const other: MountainId = better === "blackcomb" ? "whistler" : "blackcomb";
    const bc = better === "blackcomb" ? b : w;
    const oc = other === "blackcomb" ? b : w;
    reasons.push({
      weight: Math.abs(b.access - w.access),
      text:
        bc.alpineOpen === 0 && oc.alpineOpen === 0
          ? `两边高山缆车都没开，${MOUNTAIN_LABEL[better]} 中低山缆车开得更全`
          : oc.alpineOpen === 0 && oc.alpineTotal > 0
            ? `${MOUNTAIN_LABEL[other]} 高山缆车全关（${alpineText(oc)}），${MOUNTAIN_LABEL[better]} 高山开 ${alpineText(bc)}`
            : `${MOUNTAIN_LABEL[better]} 缆车开得更全（高山 ${alpineText(bc)}，${MOUNTAIN_LABEL[other]} ${alpineText(oc)}）`,
    });
  }
  if (b.gondolaWait != null && w.gondolaWait != null && Math.abs(b.gondolaWait - w.gondolaWait) >= 5) {
    const better = b.gondolaWait < w.gondolaWait ? "Blackcomb" : "Whistler";
    reasons.push({
      weight: Math.abs(b.gondolaWait - w.gondolaWait) * 2,
      text: `${better} 上山 gondola 少排约 ${Math.abs(b.gondolaWait - w.gondolaWait)} 分钟（${b.gondolaWait} vs ${w.gondolaWait} 分钟）`,
    });
  } else if (b.avgWait != null && w.avgWait != null && Math.abs(b.avgWait - w.avgWait) >= 4) {
    const better = b.avgWait < w.avgWait ? "Blackcomb" : "Whistler";
    reasons.push({
      weight: Math.abs(b.avgWait - w.avgWait) * 2,
      text: `${better} 关键缆车整体排队更短（平均约 ${Math.round(Math.min(b.avgWait, w.avgWait))} vs ${Math.round(Math.max(b.avgWait, w.avgWait))} 分钟）`,
    });
  }
  if (icyBonus >= 3) {
    reasons.push({
      weight: 40 + icyBonus,
      text: `${tomorrow ? "明天" : "今天"}偏冰（冰类雪道约占 ${Math.round(iceShare * 100)}%${flNow != null ? `，${tomorrow ? "明日" : ""}冻结线 ${Math.round(flNow)}m` : ""}），冰天 Whistler 压雪道和地形更友好，雪质项给 Whistler 加成`,
    });
  } else if (Math.abs(b.snowQ - w.snowQ) >= 4) {
    const better = b.snowQ > w.snowQ ? "Blackcomb" : "Whistler";
    reasons.push({
      weight: Math.abs(b.snowQ - w.snowQ) * 1.5,
      text: `${better} ${tomorrow ? "明日" : ""}雪道雪况推断更好（海拔/坡向对冻结线和新雪更有利）`,
    });
  }
  if ((b.alpineHold > 0) !== (w.alpineHold > 0)) {
    const held = b.alpineHold > 0 ? "Blackcomb" : "Whistler";
    reasons.push({
      weight: 14,
      text: `${held} 有高山缆车暂停（hold），风或能见度可能在影响高山`,
    });
  }
  const terrainRatio = TERRAIN_LEN.blackcomb / Math.max(1, TERRAIN_LEN.whistler);
  if (terrainRatio > 1.18 || terrainRatio < 0.85) {
    const better = terrainRatio > 1 ? "Blackcomb" : "Whistler";
    reasons.push({
      weight: 8,
      text: `${better} 雪道总长度更多`,
    });
  }
  // Neutral fillers from the shared weather/snow picture. In 明日 mode
  // `snow` is tomorrow's forecast recast, so its "past 24h" is tonight
  // through tomorrow afternoon — worded as 明日新雪.
  const fl = snow.freezingLevelNowM;
  if (Math.abs(b.snowQ - w.snowQ) < 4 && icyBonus < 3) {
    reasons.push({
      weight: 3,
      text: `两边雪质接近${fl != null ? `，${tomorrow ? "明日" : ""}冻结线 ${Math.round(fl)}m` : ""}，雪况不拉开差距`,
    });
  }
  if (snow.snowfallPast24Cm != null && snow.snowfallPast24Cm >= 10) {
    reasons.push({
      weight: 2,
      text: tomorrow
        ? `明日预报新雪 ${snow.snowfallPast24Cm}cm（今晚到明天下午），高山新雪是明天的重点`
        : `近24h新雪 ${snow.snowfallPast24Cm}cm，高山新雪是今天的重点`,
    });
  }
  if (weather && (weather.kind === "snow" || weather.kind === "heavySnow")) {
    reasons.push({
      weight: 2,
      text: tomorrow
        ? `明天白天预计下雪${weather.snowfallCmH != null && weather.snowfallCmH > 0 ? `（平均约 ${weather.snowfallCmH.toFixed(1)} cm/h）` : ""}，能见度打折，树林和压雪道更稳`
        : `高山正在下雪${weather.snowfallCmH != null && weather.snowfallCmH > 0 ? `（约 ${weather.snowfallCmH.toFixed(1)} cm/h）` : ""}，能见度打折，树林和压雪道更稳`,
    });
  }
  if (wind >= 35) {
    reasons.push({
      weight: 2,
      text: tomorrow
        ? `明天高山风平均约 ${Math.round(wind)} km/h 偏大，高山缆车有 hold 风险`
        : `高山风 ${Math.round(wind)} km/h 偏大，高山缆车可能随时 hold`,
    });
  }
  if (!neutralLifts && (b.avgWait == null || w.avgWait == null)) {
    reasons.push({
      weight: 4,
      text: "有关键缆车等待未公布，排队项按中性分处理，不估算等待",
    });
  }
  // Unconditional fillers (lowest weight) so there are always 3 reasons.
  reasons.push({
    weight: 1,
    text: tomorrow
      ? `明日高山约 ${alpineBand?.tempNowC != null ? `${alpineBand.tempNowC.toFixed(1)}°C` : "—"}，预报新雪 ${snow.snowfallPast24Cm}cm`
      : `高山 ${alpineBand?.tempNowC != null ? `${alpineBand.tempNowC.toFixed(1)}°C` : "—"}，24h新雪 ${snow.snowfallPast24Cm != null ? `${snow.snowfallPast24Cm}cm` : "—"}`,
  });
  reasons.push({
    weight: 0.6,
    text: `雪道总长度：Blackcomb 约 ${Math.round(TERRAIN_LEN.blackcomb / 1000)}km · Whistler 约 ${Math.round(TERRAIN_LEN.whistler / 1000)}km`,
  });
  reasons.push({
    weight: 0.5,
    text: tomorrow
      ? `明天高山风平均约 ${Math.round(wind)} km/h${weather ? `，预计${weather.label}` : ""}`
      : `高山风 ${Math.round(wind)} km/h${weather ? `，当前${weather.label}` : ""}`,
  });

  // Route: Whistler won, but its village gondola queue is at least 15 min
  // longer than Excalibur's published wait — go up Blackcomb first, then
  // Peak 2 Peak across. Only with both waits actually published (never
  // estimated), Excalibur's two segments open, and Peak 2 Peak confirmed
  // open; otherwise no route line.
  let route: string | null = null;
  if (!neutralLifts && winner === "whistler") {
    const wvg = entryByLift.get("Whistler Village Gondola Lower") ?? null;
    const excLow = entryByLift.get("Excalibur Gondola Lower") ?? null;
    const excUp = entryByLift.get("Excalibur Gondola Upper") ?? null;
    const p2p = entryByLift.get("Peak 2 Peak Gondola") ?? null;
    if (
      wvg?.status === "open" && wvg.waitMin != null &&
      excLow?.status === "open" && excLow.waitMin != null &&
      excUp?.status === "open" &&
      p2p?.status === "open" &&
      wvg.waitMin - excLow.waitMin >= 15
    ) {
      route =
        `路线：Whistler Village Gondola 排队 ${wvg.waitMin} 分钟，比 Excalibur（${excLow.waitMin} 分钟）` +
        `多 ${wvg.waitMin - excLow.waitMin} 分钟——先坐 Excalibur 上 Blackcomb，再 Peak 2 Peak 过去 Whistler`;
    }
  }

  return {
    mode,
    totals,
    winner,
    headline,
    note: tomorrow
      ? "雪场已关（BC 时间 15:30 后），按明天预报评分；明天缆车状态未公布，缆车可达性与排队按中性分处理。"
      : preOpen
        ? "缆车未开/未全部开放（BC 时间 9:00 前），按今日预报评分；缆车可达性与排队按中性分处理，缆车开放过半后切换实时评分。"
        : null,
    preOpen,
    route,
    reasons: reasons
      .sort((a, b2) => b2.weight - a.weight)
      .slice(0, 3)
      .map((r) => r.text),
  };
}
