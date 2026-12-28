import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  RUNS, LIFTS, PYLONS, PEAKS, GRID, WIDTH_M, HEIGHT_M,
  heightAt, groundY, yOf, DIFF_COLOR, LIFT_LINE_COLOR, LIFT_HOLD_COLOR,
  classifySnow, SNOW_CLASS_COLOR, SNOW_CLASS_ALPHA,
  type Diff, type LiftStatus, type SnowData, type WeatherKind,
} from "./data";

export interface LiftStatusInfo {
  status: LiftStatus;
  waitMin: number | null;
}

export type Preset = "overview" | "whistler" | "blackcomb" | "village";

interface Callbacks {
  onPickRun: (index: number | null) => void;
  onPickLift: (index: number | null) => void;
}

// Schematic run widths (m) at close zoom; applyRunWidths() scales them
// down to ~0.7x at overview distance so the network reads as fine lines
// instead of thick ribbons. The white casing adds CASING_EXTRA total.
const DIFF_WIDTH: Record<Diff, number> = { green: 30, blue: 26, black: 21, red: 16, grey: 15 };
const CASING_EXTRA = 7;

// The overview framing — from the Whistler village side looking at both
// peaks, Blackcomb left and Whistler right — is azimuth 0° for rotation
// purposes. The camera may swing ±60° left/right of that angle and no
// further, so it never goes behind the peaks. In OrbitControls terms the
// 0° direction is atan2(offset.x, offset.z) ≈ -165.4°; the limits are
// centered on it, which puts the default view exactly mid-swing.
const OVERVIEW_OFFSET = new THREE.Vector3(-2400, 5200, -9200);
const ZERO_AZIMUTH = Math.atan2(OVERVIEW_OFFSET.x, OVERVIEW_OFFSET.z);
const AZIMUTH_SWING = Math.PI / 3; // ±60° around the 0° overview angle

/**
 * Camera offset at exactly the 0° azimuth, preserving the horizontal
 * distance and height of the given offset. Every preset and search flight
 * goes through this so each one lands dead-center in the ±60° swing —
 * hand-picked offsets sat up to 8° off-center (Blackcomb), which left
 * 68° of rotation one way and only 52° the other.
 */
function offsetAtZeroAzimuth(offset: THREE.Vector3): THREE.Vector3 {
  const horizontal = Math.hypot(offset.x, offset.z);
  return new THREE.Vector3(
    horizontal * Math.sin(ZERO_AZIMUTH),
    offset.y,
    horizontal * Math.cos(ZERO_AZIMUTH),
  );
}

function densify(pts: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  const last = pts[pts.length - 1];
  if (last) out.push(last);
  return out;
}

/**
 * Round the corners of an OSM centerline: each interior vertex is filleted
 * with a quadratic Bézier trimmed at most 36m (and at most 40% of the
 * shorter adjacent segment), so the curve stays within a few meters of the
 * surveyed line — switchbacks read as arcs instead of sharp Vs, but the run
 * never visibly leaves its real course. Endpoints are preserved exactly.
 * Every smoothed point is still draped on the terrain in addRibbon(), so
 * rounding cannot push a run through a hillside.
 */
function smoothPath(pts: [number, number][]): [number, number][] {
  const clean: [number, number][] = [];
  for (const p of pts) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 3) clean.push(p);
  }
  if (clean.length < 3) return clean.length ? clean : pts;
  const out: [number, number][] = [clean[0]!];
  const push = (p: [number, number]) => {
    const last = out[out.length - 1]!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1.5) out.push(p);
  };
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1]!;
    const cur = clean[i]!;
    const next = clean[i + 1]!;
    const inX = cur[0] - prev[0];
    const inZ = cur[1] - prev[1];
    const outX = next[0] - cur[0];
    const outZ = next[1] - cur[1];
    const lIn = Math.hypot(inX, inZ);
    const lOut = Math.hypot(outX, outZ);
    if (lIn < 1 || lOut < 1) {
      push(cur);
      continue;
    }
    const ux = inX / lIn;
    const uz = inZ / lIn;
    const vx = outX / lOut;
    const vz = outZ / lOut;
    const turn = Math.acos(Math.max(-1, Math.min(1, ux * vx + uz * vz)));
    if (turn < 0.05) {
      push(cur);
      continue;
    }
    const trim = Math.min(36, 0.4 * lIn, 0.4 * lOut);
    const ax = cur[0] - ux * trim;
    const az = cur[1] - uz * trim;
    const bx = cur[0] + vx * trim;
    const bz = cur[1] + vz * trim;
    const steps = Math.max(3, Math.min(12, Math.ceil((trim * turn) / 5) + 2));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const w0 = (1 - t) * (1 - t);
      const w1 = 2 * (1 - t) * t;
      const w2 = t * t;
      push([w0 * ax + w1 * cur[0] + w2 * bx, w0 * az + w1 * cur[1] + w2 * bz]);
    }
  }
  push(clean[clean.length - 1]!);
  return out;
}

interface RibbonBatch {
  positions: number[];
  colors: number[];
  indices: number[];
  faceRun: number[];
  /**
   * Per-vertex spine data for zoom-tracked width (6 floats/vertex):
   * center x/z, offset x/z at width scale 1, center ground Y + lift, and
   * ground-Y change per unit scale — so applyRunWidths() can narrow the
   * ribbon toward its centerline while keeping every vertex draped.
   */
  spine: number[];
}

function emptyBatch(): RibbonBatch {
  return { positions: [], colors: [], indices: [], faceRun: [], spine: [] };
}

function addRibbon(
  batch: RibbonBatch,
  pts: [number, number][],
  width: number,
  liftM: number,
  color: THREE.Color,
  runIndex: number,
  opts: { smooth?: boolean; caps?: boolean; step?: number } = {},
): { start: number; count: number } {
  const start = batch.positions.length / 3;
  const smooth = opts.smooth ?? true;
  const dense = densify(smooth ? smoothPath(pts) : pts, opts.step ?? (smooth ? 14 : 45));
  const half = width / 2;
  const pushVertex = (cx: number, cz: number, ox: number, oz: number, centerY: number) => {
    const ex = cx + ox;
    const ez = cz + oz;
    const edgeY = groundY(ex, ez);
    batch.positions.push(ex, edgeY + liftM, ez);
    // RGBA: alpha carries the edge feather so runs dissolve with the terrain
    batch.colors.push(color.r, color.g, color.b, edgeFade(ex, ez, 0.85));
    batch.spine.push(cx, cz, ox, oz, centerY + liftM, edgeY - centerY);
    return batch.positions.length / 3 - 1;
  };
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]!;
    const prev = dense[Math.max(0, i - 1)]!;
    const next = dense[Math.min(dense.length - 1, i + 1)]!;
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    const px = -dz * half;
    const pz = dx * half;
    const centerY = groundY(p[0], p[1]);
    pushVertex(p[0], p[1], -px, -pz, centerY);
    pushVertex(p[0], p[1], px, pz, centerY);
    if (i > 0) {
      const a = start + (i - 1) * 2;
      batch.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      batch.faceRun.push(runIndex, runIndex);
    }
  }
  // Round caps: a semicircle fan at each end, so run ends and segment
  // junctions terminate in a half-disc instead of a flat cut.
  if ((opts.caps ?? true) && dense.length >= 2) {
    const cap = (end: [number, number], toward: [number, number], sign: 1 | -1) => {
      let tx = (toward[0] - end[0]) * sign;
      let tz = (toward[1] - end[1]) * sign;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len; tz /= len;
      const px = -tz;
      const pz = tx;
      const centerY = groundY(end[0], end[1]);
      const center = pushVertex(end[0], end[1], 0, 0, centerY);
      const arcSteps = 7;
      let prevIdx = -1;
      for (let s = 0; s <= arcSteps; s++) {
        const th = (s / arcSteps) * Math.PI;
        const ox = half * (px * Math.cos(th) + tx * Math.sin(th));
        const oz = half * (pz * Math.cos(th) + tz * Math.sin(th));
        const idx = pushVertex(end[0], end[1], ox, oz, centerY);
        if (prevIdx >= 0) {
          batch.indices.push(center, prevIdx, idx);
          batch.faceRun.push(runIndex);
        }
        prevIdx = idx;
      }
    };
    // Start cap bulges opposite the direction of travel, end cap along it.
    cap(dense[0]!, dense[1]!, -1);
    cap(dense[dense.length - 1]!, dense[dense.length - 2]!, -1);
  }
  return { start, count: dense.length * 2 };
}

function hashNoise(x: number, z: number): number {
  const s = 0.0011;
  const ix = Math.floor(x * s);
  const iz = Math.floor(z * s);
  const fx = x * s - ix;
  const fz = z * s - iz;
  const h = (a: number, b: number) => {
    const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  return (
    h(ix, iz) * (1 - ux) * (1 - uz) + h(ix + 1, iz) * ux * (1 - uz) +
    h(ix, iz + 1) * (1 - ux) * uz + h(ix + 1, iz + 1) * ux * uz
  );
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Haze color the model edges dissolve into: neutral white/grey in
 *  every weather tier, matching the below-horizon ground (see
 *  GROUND below) so the model never sits on a blue field. */
const HAZE = new THREE.Color("#edf0f0");

/** Below-terrain / below-horizon ground color: the same white/grey in
 *  all weather tiers (user 2026-12-27: 山体下面应该都是一样的白色/灰色，
 *  不应该因为天气 3D 模型下面就蓝色了）. Weather tints only the sky
 *  above the horizon; the apron disc under the terrain and the sky
 *  dome's lower hemisphere stay this neutral tone. */
const GROUND = "#e6eaeb";
const APRON_INNER = "#eff1f1";

/**
 * Edge feather alpha: 1 in the interior, easing to 0 at the terrain rim so
 * the square DEM tile melts into the background instead of ending in a hard
 * cut. Distance is a superellipse (rounded rectangle) in normalized tile
 * coordinates, so corners — the most visible hard edges — fade first and
 * the ski area itself (r ≲ 0.75) stays fully opaque. Terrain starts fading
 * earlier than runs/cables so the backdrop softens while the content on it
 * stays readable almost to the rim.
 */
function edgeFade(x: number, z: number, start: number): number {
  const nx = Math.abs(x) / (WIDTH_M / 2);
  const nz = Math.abs(z) / (HEIGHT_M / 2);
  const r = Math.pow(Math.pow(nx, 4) + Math.pow(nz, 4), 0.25);
  return 1 - smooth(start, 0.995, r);
}

/**
 * Weather look per tier （晴天/多云/阴天/雪天/大雪）, driven by live
 * Open-Meteo data via setWeather(). Sky gradient + procedural cloud cover
 * + sun glow, fog density/color, light levels, terrain tint and snowfall
 * particles all lerp between tiers so a change rolls in like weather
 * instead of snapping. Run ribbons and lift cables are fog-exempt and
 * untinted, so the base map stays readable even in 大雪.
 */
interface WeatherParams {
  skyTop: THREE.Color;
  skyMid: THREE.Color;
  horizon: THREE.Color;
  cloudColor: THREE.Color;
  cloudAmt: number;
  sunGlow: number;
  fogColor: THREE.Color;
  fogNear: number;
  fogFar: number;
  hemi: number;
  sun: number;
  terrainTint: THREE.Color;
  apronInner: THREE.Color;
  apronOuter: THREE.Color;
  /** Fraction of the particle pool shown (0 = no falling snow). */
  snowDensity: number;
  snowSizePx: number;
  snowOpacity: number;
  snowFall: number; // world units / s
}

function weatherParams(p: {
  skyTop: string; skyMid: string; horizon: string; cloudColor: string;
  cloudAmt: number; sunGlow: number; fogColor: string; fogNear: number;
  fogFar: number; hemi: number; sun: number; terrainTint: string;
  apronInner: string; apronOuter: string; snowDensity: number;
  snowSizePx: number; snowOpacity: number; snowFall: number;
}): WeatherParams {
  return {
    ...p,
    skyTop: new THREE.Color(p.skyTop),
    skyMid: new THREE.Color(p.skyMid),
    horizon: new THREE.Color(p.horizon),
    cloudColor: new THREE.Color(p.cloudColor),
    fogColor: new THREE.Color(p.fogColor),
    terrainTint: new THREE.Color(p.terrainTint),
    apronInner: new THREE.Color(p.apronInner),
    apronOuter: new THREE.Color(p.apronOuter),
  };
}

const WEATHER_LOOK: Record<WeatherKind, WeatherParams> = {
  sunny: weatherParams({
    skyTop: "#2e7cd6", skyMid: "#79b8e8", horizon: "#e6f3fb",
    cloudColor: "#ffffff", cloudAmt: 0.1, sunGlow: 1,
    fogColor: "#dcecf7", fogNear: 24000, fogFar: 60000,
    hemi: 1.25, sun: 1.3, terrainTint: "#fff8ec",
    apronInner: APRON_INNER, apronOuter: GROUND,
    snowDensity: 0, snowSizePx: 3, snowOpacity: 0, snowFall: 400,
  }),
  partly: weatherParams({
    skyTop: "#5b9bd8", skyMid: "#a8cbe8", horizon: "#eef4f8",
    cloudColor: "#f7fafc", cloudAmt: 0.48, sunGlow: 0.55,
    fogColor: "#e2ecf3", fogNear: 19000, fogFar: 52000,
    hemi: 1.15, sun: 1.05, terrainTint: "#fbfdff",
    apronInner: APRON_INNER, apronOuter: GROUND,
    snowDensity: 0, snowSizePx: 3, snowOpacity: 0, snowFall: 400,
  }),
  overcast: weatherParams({
    skyTop: "#9aa7b1", skyMid: "#c3ccd2", horizon: "#e8ebec",
    cloudColor: "#d7dde1", cloudAmt: 0.95, sunGlow: 0,
    fogColor: "#dde3e6", fogNear: 13000, fogFar: 42000,
    hemi: 0.95, sun: 0.35, terrainTint: "#eef1f3",
    apronInner: APRON_INNER, apronOuter: GROUND,
    snowDensity: 0, snowSizePx: 3, snowOpacity: 0, snowFall: 400,
  }),
  snow: weatherParams({
    skyTop: "#aebac2", skyMid: "#ccd5da", horizon: "#eef1f2",
    cloudColor: "#e2e7ea", cloudAmt: 0.92, sunGlow: 0,
    fogColor: "#e0e6e9", fogNear: 11000, fogFar: 36000,
    hemi: 1, sun: 0.3, terrainTint: "#f2f5f7",
    apronInner: APRON_INNER, apronOuter: GROUND,
    snowDensity: 0.8, snowSizePx: 6.8, snowOpacity: 0.95, snowFall: 560,
  }),
  heavySnow: weatherParams({
    skyTop: "#98a5ae", skyMid: "#bcc7cd", horizon: "#e9edef",
    cloudColor: "#d3dade", cloudAmt: 1, sunGlow: 0,
    fogColor: "#dbe2e5", fogNear: 8500, fogFar: 30000,
    hemi: 0.92, sun: 0.22, terrainTint: "#e9edf0",
    apronInner: APRON_INNER, apronOuter: GROUND,
    snowDensity: 1, snowSizePx: 9.5, snowOpacity: 1, snowFall: 800,
  }),
};

function cloneWeather(p: WeatherParams): WeatherParams {
  return {
    ...p,
    skyTop: p.skyTop.clone(), skyMid: p.skyMid.clone(),
    horizon: p.horizon.clone(), cloudColor: p.cloudColor.clone(),
    fogColor: p.fogColor.clone(), terrainTint: p.terrainTint.clone(),
    apronInner: p.apronInner.clone(), apronOuter: p.apronOuter.clone(),
  };
}

interface Cabin {
  lift: number;
  t: number; // meters along cable
  dir: 1 | -1;
  speed: number;
  gondola: boolean;
  slot: number;
}

interface Label {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  maxDist: number;
  priority: number;
  kind: "poi" | "lift";
  liftIndex: number | null;
  widthPx: number;
  heightPx: number;
  /** Lift labels: suffix after the name — wait minutes when open, or
   *  暂停/关闭/待开放 when the board confirms not open. */
  suffixEl?: HTMLSpanElement;
  baseWidthPx?: number;
  /** Lift labels: px per suffix character, for collision width. */
  suffixCharPx?: number;
  /** Lift labels: board-confirmed not open (hold/closed/scheduled);
   *  boosts collision priority so a dashed line's name stays visible. */
  notOpen?: boolean;
  /** Lift labels: board-confirmed on hold (amber pill accents). */
  onHold?: boolean;
  /** Lift labels: fallback anchor points along the same cable, best
   *  first. updateLabels() tries them in order when the primary
   *  anchor's pill would collide — a fixed anchor that is clear in
   *  plan view can project onto a neighbour at rotated angles, and
   *  sliding along the cable rescues the name instead of culling it
   *  (2026-12-27, user: 名字很多角度显示不出来）. */
  altPos?: THREE.Vector3[];
  /** The two village-base gondola lowers: never culled by collision
   *  or terrain occlusion (still hidden when off-screen / behind the
   *  camera / lifts layer off). Their parallel cables put the two
   *  pills on top of each other at overview, and plain priority
   *  ordering culled Excalibur Lower against Whistler Village Lower
   *  despite its top rank (user screenshot 2026-12-27). */
  top?: boolean;
  /** Whistler Peak / Blackcomb Peak name+elevation: the highest
   *  label priority of all — placed before every lift pill, never
   *  collision- or occlusion-culled. If the summit anchor itself is
   *  taken (only a user-selected lift can be placed earlier),
   *  updateLabels() shifts the peak label to a nearby clear spot
   *  instead of hiding it, and its reserved box makes colliding
   *  lift pills slide along their cable or wait (user 2026-12-27:
   *  很多视角看不到whistler peak 多少多少m — peak priority 96 sat
   *  below gondolas at 100+len/120 plus the not-open boost, so
   *  alpine lift pills claimed the summit space first). Still
   *  hidden when off-screen / behind the camera. */
  peak?: boolean;
}

export class SkiScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private container: HTMLElement;
  private cb: Callbacks;
  private raf = 0;
  private clock = new THREE.Clock();
  private runMeshes = new Map<Diff, THREE.Mesh>();
  private runCasingMeshes = new Map<Diff, THREE.Mesh>();
  /** Invisible wider ribbons for tap picking (visible lines got thinner). */
  private runPickMeshes = new Map<Diff, THREE.Mesh>();
  /** Run casing/color batches whose width tracks zoom (applyRunWidths). */
  private runBatches: { batch: RibbonBatch; mesh: THREE.Mesh }[] = [];
  private highlightBatch: { batch: RibbonBatch; mesh: THREE.Mesh } | null = null;
  private runMpp = 0;
  private runWidthScale = 1;
  /** Snow heatmap overlay (terrain tint under runs/lifts), built lazily. */
  private heatmapMesh: THREE.Mesh | null = null;
  /** Terrain-vertex indices the decimated heatmap mesh is built from. */
  private heatmapVerts: number[] = [];
  /** Per-terrain-vertex data kept for heatmap classification. */
  private terrainVerts: { x: number; z: number; h: number; nx: number; ny: number; nz: number }[] = [];
  private liftsVisible = true;
  private selectedLiftIndex: number | null = null;
  private liftGroup = new THREE.Group();
  private highlight = new THREE.Group();
  private cablePaths: { pts: THREE.Vector3[]; cum: number[]; total: number }[] = [];
  private cabins: Cabin[] = [];
  private gondolaMesh: THREE.InstancedMesh | null = null;
  private chairMesh: THREE.InstancedMesh | null = null;
  private cableMesh: THREE.InstancedMesh | null = null;
  /** White casing as a flat ribbon under the red cable (see buildLifts). */
  private cableCasingMesh: THREE.Mesh | null = null;
  private cableSegLift: number[] = [];
  /**
   * Per-segment cable geometry, kept so line width can track the camera
   * (ski-map lines are a near-constant screen width, not a fixed world
   * width) and closed lifts can be dashed by hiding alternate segments.
   */
  private cableSegs: {
    lift: number;
    pos: THREE.Vector3;
    end: THREE.Vector3;
    /** Unit horizontal perpendicular / direction, for the casing ribbon. */
    perp: THREE.Vector3;
    dir: THREE.Vector3;
    quat: THREE.Quaternion;
    len: number;
    /** Width multiplier by lift type: gondolas boldest, drag lifts thin. */
    widthScale: number;
    /** Meters from the lift's start, for the dash pattern. */
    dist: number;
    visible: boolean;
  }[] = [];
  /** Meters-per-pixel the cable matrices were last built for. */
  private cableMpp = 0;
  /** Per-segment edge-feather factor (1 interior → 0 at rim) for cable tint. */
  private cableSegFade: number[] = [];
  private labels: Label[] = [];
  private liftLabels = new Map<number, Label>();
  private labelLayer: HTMLDivElement;
  private tween: { t: number; dur: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTg: THREE.Vector3; toTg: THREE.Vector3 } | null = null;
  private resizeObs: ResizeObserver;
  private downAt: { x: number; y: number; time: number } | null = null;
  private disposed = false;
  // Weather system: current params lerp toward the target tier each frame.
  private skyMat: THREE.ShaderMaterial | null = null;
  private apronMat: THREE.ShaderMaterial | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  private terrainMat: THREE.MeshBasicMaterial | null = null;
  private snowPoints: THREE.Points | null = null;
  private snowMat: THREE.ShaderMaterial | null = null;
  private snowPool = 0;
  private weatherCur: WeatherParams = cloneWeather(WEATHER_LOOK.partly);
  private weatherTarget: WeatherParams = WEATHER_LOOK.partly;
  private weatherTime = 0;
  private windVec = new THREE.Vector2(60, 0); // current drift, world units/s
  private windTarget = new THREE.Vector2(60, 0);
  private reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(container: HTMLElement, cb: Callbacks) {
    this.container = container;
    this.cb = cb;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
    container.appendChild(this.renderer.domElement);

    this.labelLayer = document.createElement("div");
    // z-index:1 keeps labels above the canvas but inside the map
    // container's stacking context (App gives it z-0), so the peak
    // labels' own z-index:10 can never paint over the top panels
    // (user 2026-12-27: 展开 tab 时 Whistler/Blackcomb Peak 字体还是
    // 显示在面板文字上面）. UI panels sit at z-20+ in App.
    this.labelLayer.style.cssText =
      "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:1";
    container.appendChild(this.labelLayer);

    this.camera = new THREE.PerspectiveCamera(42, 1, 50, 120000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    // Rotation limits: ±60° left/right of the 0° overview angle (see
    // ZERO_AZIMUTH above) — top-down and left/right are fine, but no 360°
    // spin behind the peaks. OrbitControls normalizes the <-π min into
    // the wrap-around branch, which is exactly this symmetric range.
    this.controls.minAzimuthAngle = ZERO_AZIMUTH - AZIMUTH_SWING;
    this.controls.maxAzimuthAngle = ZERO_AZIMUTH + AZIMUTH_SWING;
    this.controls.minPolarAngle = 0.1;
    this.controls.maxPolarAngle = 1.45;
    this.controls.minDistance = 650;
    this.controls.maxDistance = 27000;
    // No auto-rotate: this is a map instrument; cabins provide idle motion
    // and the opening framing must stay put until the user drags.
    this.controls.autoRotate = false;

    this.buildSky();
    this.buildTerrain();
    this.buildRuns();
    this.buildLifts();
    this.buildSnowfall();
    this.buildLabels();
    this.applyWeather();
    this.scene.add(this.highlight);
    this.flyTo("overview", true);

    this.renderer.domElement.addEventListener("pointerdown", this.onPointerDown);
    this.renderer.domElement.addEventListener("pointerup", this.onPointerUp);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.loop();
  }

  // ---------- construction ----------

  private buildSky() {
    this.scene.fog = new THREE.Fog(0xe2ecf3, 19000, 52000);
    const geo = new THREE.SphereGeometry(65000, 24, 16);
    // Weather sky: gradient + sun glow + procedural cloud layer, all
    // uniform-driven so setWeather() can roll 晴天→大雪 smoothly.
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color("#5b9bd8") },
        uMid: { value: new THREE.Color("#a8cbe8") },
        uHorizon: { value: new THREE.Color("#eef4f8") },
        uGround: { value: new THREE.Color(GROUND) },
        uCloudColor: { value: new THREE.Color("#f7fafc") },
        uCloudAmt: { value: 0.48 },
        uSunGlow: { value: 0.55 },
        uSunDir: { value: new THREE.Vector3(-9000, 11000, 8000).normalize() },
        uTime: { value: 0 },
      },
      vertexShader: "varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader: `varying vec3 vP;
        uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uGround;
        uniform vec3 uCloudColor; uniform float uCloudAmt;
        uniform float uSunGlow; uniform vec3 uSunDir; uniform float uTime;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float noise(vec2 p){
          vec2 i = floor(p); vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0,0.0)), u.x),
                     mix(hash(i + vec2(0.0,1.0)), hash(i + vec2(1.0,1.0)), u.x), u.y);
        }
        float fbm(vec2 p){
          float v = 0.0; float a = 0.55;
          for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.3; a *= 0.5; }
          return v;
        }
        void main(){
          vec3 dir = normalize(vP);
          float h = dir.y;
          vec3 c = h > 0.18 ? mix(uMid, uTop, smoothstep(0.18,0.75,h))
                            : mix(uHorizon, uMid, smoothstep(0.0,0.18,h));
          // Below the horizon the dome is the neutral ground tone in
          // every tier — weather blue lives only above the horizon, so
          // the area under the terrain model stays white/grey.
          float above = smoothstep(-0.01, 0.05, h);
          c = mix(uGround, c, above);
          // Sun glow (晴天/多云 only; uSunGlow fades to 0 under cloud).
          float sd = max(dot(dir, uSunDir), 0.0);
          c += vec3(1.0,0.93,0.78) * uSunGlow * above * (pow(sd, 220.0) * 0.9 + pow(sd, 10.0) * 0.22);
          // Cloud layer projected on the dome, drifting slowly; fades out
          // at the horizon so it never slices into the terrain feather.
          vec2 cuv = dir.xz / (abs(h) + 0.30) * 1.35 + vec2(uTime * 0.006, uTime * 0.0025);
          float n = fbm(cuv * 1.7);
          float cover = smoothstep(1.0 - uCloudAmt - 0.28, 1.0 - uCloudAmt + 0.38, n);
          cover *= smoothstep(0.01, 0.24, h);
          vec3 cloud = uCloudColor * (0.90 + 0.14 * n);
          c = mix(c, cloud, cover * 0.92);
          gl_FragColor = vec4(c,1.0);
        }`,
    });
    this.skyMat = mat;
    this.scene.add(new THREE.Mesh(geo, mat));

    // Soft apron under the terrain: a valley-height disc whose alpha falls
    // off radially, so the feathered terrain rim dissolves into a haze
    // plain instead of floating against the sky. The plain is the same
    // neutral white/grey in every weather tier (APRON_INNER -> GROUND,
    // matching the sky dome below the horizon); only the sky above the
    // horizon takes the weather tint.
    const apronMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uInner: { value: new THREE.Color(APRON_INNER) },
        uOuter: { value: new THREE.Color(GROUND) },
      },
      vertexShader:
        "varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader: `varying vec2 vP;
        uniform vec3 uInner; uniform vec3 uOuter;
        void main(){
          float r = length(vP);
          float a = 0.97 * (1.0 - smoothstep(6800.0, 20500.0, r));
          vec3 c = mix(uInner, uOuter, smoothstep(6000.0, 20500.0, r));
          gl_FragColor = vec4(c, a);
        }`,
    });
    this.apronMat = apronMat;
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(44000, 44000), apronMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = yOf(598); // just below the lowest terrain (629m)
    apron.renderOrder = 0;
    this.scene.add(apron);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xdfe8f0, 1.15);
    this.scene.add(this.hemiLight);
    this.sunLight = new THREE.DirectionalLight(0xfff3e0, 1.05);
    this.sunLight.position.set(-9000, 11000, 8000);
    this.scene.add(this.sunLight);
  }

  /**
   * Falling-snow particles: one Points draw, motion computed in the
   * vertex shader from per-flake seeds (fall + wind drift + sway, wrapped
   * in a world box over the ski area), so the CPU cost per frame is just
   * a few uniform writes — smooth on phones. Density is the draw range:
   * 雪天 shows half the pool, 大雪 all of it, other tiers hide the points.
   */
  private buildSnowfall() {
    const w = this.container.clientWidth || 390;
    const h = this.container.clientHeight || 700;
    this.snowPool = Math.round(Math.max(1800, Math.min(3600, (w * h) / 170)));
    const seeds = new Float32Array(this.snowPool * 4);
    for (let i = 0; i < this.snowPool; i++) {
      seeds[i * 4] = Math.random();
      seeds[i * 4 + 1] = Math.random();
      seeds[i * 4 + 2] = Math.random();
      seeds[i * 4 + 3] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    // Dummy positions; the shader places flakes from aSeed.
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.snowPool * 3), 3));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uFall: { value: 430 },
        uWind: { value: new THREE.Vector2(60, 0) },
        uSizePx: { value: 3.4 },
        uOpacity: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
        uBox: { value: new THREE.Vector3(WIDTH_M * 1.15, 4300, HEIGHT_M * 1.15) },
      },
      vertexShader: `
        attribute vec4 aSeed;
        uniform float uTime; uniform float uFall; uniform vec2 uWind;
        uniform float uSizePx; uniform float uPixelRatio; uniform vec3 uBox;
        varying float vAlpha;
        void main(){
          float rand = aSeed.w;
          vec3 p;
          p.x = mod(aSeed.x * uBox.x + uWind.x * uTime * (0.6 + rand * 0.7), uBox.x) - uBox.x * 0.5;
          p.z = mod(aSeed.z * uBox.z + uWind.y * uTime * (0.6 + rand * 0.7), uBox.z) - uBox.z * 0.5;
          p.y = uBox.y - mod(aSeed.y * uBox.y + uTime * uFall * (0.65 + rand * 0.7), uBox.y);
          p.x += sin(uTime * (0.7 + rand) + rand * 40.0) * 85.0;
          p.z += cos(uTime * (0.6 + rand * 0.8) + rand * 31.0) * 70.0;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.0, -mv.z);
          // Mild distance attenuation, clamped so flakes stay flakes at
          // both the overview and a village close-up.
          float atten = clamp(9000.0 / dist, 0.55, 1.7);
          gl_PointSize = uSizePx * (0.65 + rand * 0.8) * atten * uPixelRatio;
          vAlpha = smoothstep(500.0, 1600.0, dist) * (1.0 - smoothstep(24000.0, 34000.0, dist));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uOpacity;
        varying float vAlpha;
        void main(){
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.08, d) * uOpacity * vAlpha;
          if (a < 0.01) discard;
          // Pale blue-grey rim so flakes read against white snow too,
          // not only against the grey sky.
          vec3 c = mix(vec3(0.80, 0.87, 0.94), vec3(1.0), smoothstep(0.5, 0.12, d));
          gl_FragColor = vec4(c, a);
        }`,
    });
    this.snowMat = mat;
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 10; // above cables, below the DOM labels
    points.visible = false;
    this.snowPoints = points;
    this.scene.add(points);
  }

  /**
   * Point the weather system at a live tier (null = no data yet, keep the
   * neutral 多云 default). Wind speed/direction from the alpine band
   * drift the snowfall; direction is where the wind blows FROM.
   */
  setWeather(kind: WeatherKind | null, windKmh?: number | null, windFromDeg?: number | null) {
    if (kind) this.weatherTarget = WEATHER_LOOK[kind];
    if (windKmh != null) {
      const speed = Math.max(0, Math.min(60, windKmh)) * 7;
      const toward = (((windFromDeg ?? 270) + 180) * Math.PI) / 180;
      // Scene x = east, z = south; azimuth 0 = north = -z.
      this.windTarget.set(Math.sin(toward) * speed, -Math.cos(toward) * speed);
    }
  }

  /** Push the current (lerping) weather params into the scene. */
  private applyWeather() {
    const p = this.weatherCur;
    if (this.skyMat) {
      const u = this.skyMat.uniforms;
      (u.uTop!.value as THREE.Color).copy(p.skyTop);
      (u.uMid!.value as THREE.Color).copy(p.skyMid);
      (u.uHorizon!.value as THREE.Color).copy(p.horizon);
      (u.uCloudColor!.value as THREE.Color).copy(p.cloudColor);
      u.uCloudAmt!.value = p.cloudAmt;
      u.uSunGlow!.value = p.sunGlow;
      u.uTime!.value = this.weatherTime;
    }
    if (this.apronMat) {
      (this.apronMat.uniforms.uInner!.value as THREE.Color).copy(p.apronInner);
      (this.apronMat.uniforms.uOuter!.value as THREE.Color).copy(p.apronOuter);
    }
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(p.fogColor);
      this.scene.fog.near = p.fogNear;
      this.scene.fog.far = p.fogFar;
    }
    if (this.hemiLight) this.hemiLight.intensity = p.hemi;
    if (this.sunLight) this.sunLight.intensity = p.sun;
    if (this.terrainMat) this.terrainMat.color.copy(p.terrainTint);
    if (this.snowPoints && this.snowMat) {
      const density = p.snowDensity * (this.reducedMotion ? 0.3 : 1);
      const count = Math.round(this.snowPool * density);
      this.snowPoints.visible = count > 8 && p.snowOpacity > 0.02;
      this.snowPoints.geometry.setDrawRange(0, count);
      const u = this.snowMat.uniforms;
      u.uTime!.value = this.weatherTime;
      u.uFall!.value = p.snowFall * (this.reducedMotion ? 0.45 : 1);
      (u.uWind!.value as THREE.Vector2).copy(this.windVec);
      u.uSizePx!.value = p.snowSizePx;
      u.uOpacity!.value = p.snowOpacity;
    }
  }

  /** Roll current weather toward the target tier; called every frame. */
  private updateWeather(dt: number) {
    this.weatherTime += dt;
    const k = 1 - Math.exp(-dt / 1.1);
    const c = this.weatherCur;
    const t = this.weatherTarget;
    c.skyTop.lerp(t.skyTop, k);
    c.skyMid.lerp(t.skyMid, k);
    c.horizon.lerp(t.horizon, k);
    c.cloudColor.lerp(t.cloudColor, k);
    c.fogColor.lerp(t.fogColor, k);
    c.terrainTint.lerp(t.terrainTint, k);
    c.apronInner.lerp(t.apronInner, k);
    c.apronOuter.lerp(t.apronOuter, k);
    for (const key of [
      "cloudAmt", "sunGlow", "fogNear", "fogFar", "hemi", "sun",
      "snowDensity", "snowSizePx", "snowOpacity", "snowFall",
    ] as const) {
      c[key] += (t[key] - c[key]) * k;
    }
    this.windVec.lerp(this.windTarget, k);
    this.applyWeather();
  }

  private buildTerrain() {
    const n = GRID;
    const positions = new Float32Array(n * n * 3);
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const x = -WIDTH_M / 2 + (WIDTH_M * col) / (n - 1);
        const z = -HEIGHT_M / 2 + (HEIGHT_M * row) / (n - 1);
        const i = (row * n + col) * 3;
        positions[i] = x;
        positions[i + 1] = groundY(x, z);
        positions[i + 2] = z;
      }
    }
    const indices = new Uint32Array((n - 1) * (n - 1) * 6);
    let k = 0;
    for (let row = 0; row < n - 1; row++) {
      for (let col = 0; col < n - 1; col++) {
        const a = row * n + col;
        indices[k++] = a; indices[k++] = a + n; indices[k++] = a + 1;
        indices[k++] = a + 1; indices[k++] = a + n; indices[k++] = a + n + 1;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    const normals = geo.getAttribute("normal");

    // Apple Maps style: white snow ground, relief read from pale blue-grey
    // shading; vegetation/valley/rock are faint tints, never dark fills.
    const snow = new THREE.Color("#fbfcfd");
    const snowShadow = new THREE.Color("#d7e4f1");
    const rock = new THREE.Color("#bcc9d6");
    const forest = new THREE.Color("#d3e2d4");
    const valley = new THREE.Color("#e8ecdd");
    const glacier = new THREE.Color("#eef6fb");
    const sunDir = new THREE.Vector3(-0.5, 0.72, 0.48).normalize();
    const colors = new Float32Array(n * n * 4); // RGBA: alpha = edge feather
    const c = new THREE.Color();
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const x = -WIDTH_M / 2 + (WIDTH_M * col) / (n - 1);
        const z = -HEIGHT_M / 2 + (HEIGHT_M * row) / (n - 1);
        const h = heightAt(x, z);
        const vi = row * n + col;
        const nx = normals.getX(vi), ny = normals.getY(vi), nz = normals.getZ(vi);
        this.terrainVerts[vi] = { x, z, h, nx, ny, nz };
        const grad = Math.sqrt(Math.max(0, 1 - ny * ny)) / Math.max(ny, 0.15); // tan(slope)
        c.copy(snow);
        // north-facing blue shadow
        if (nz < 0) c.lerp(snowShadow, clamp01(-nz) * 0.75);
        // glacier: high, gentle, not south-facing
        const glac = smooth(1980, 2180, h) * (1 - smooth(0.35, 0.6, grad)) * clamp01(0.6 - nz);
        c.lerp(glacier, glac * 0.6);
        // forest below treeline on gentler slopes, patchy
        const treeLine = 1660 + hashNoise(x, z) * 220;
        const forestAmt =
          smooth(treeLine, treeLine - 480, h) *
          (1 - smooth(0.55, 0.95, grad)) *
          (0.65 + 0.35 * hashNoise(x + 9000, z - 4000));
        c.lerp(forest, clamp01(forestAmt) * 0.5);
        // valley floor
        c.lerp(valley, smooth(900, 680, h) * (1 - smooth(0.3, 0.6, grad)) * 0.45);
        // rock on steep faces
        c.lerp(rock, smooth(0.85, 1.5, grad) * 0.55);
        // baked hillshade
        const shade = 0.905 + 0.13 * Math.max(0, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
        c.multiplyScalar(shade);
        // Edge feather: alpha eases to 0 at the rim while the color itself
        // drifts to the haze tone, so the boundary reads as mist, not a
        // ghosted cut-out.
        const alpha = edgeFade(x, z, 0.8);
        c.lerp(HAZE, (1 - alpha) * 0.9);
        const i = vi * 4;
        colors[i] = Math.min(1, c.r);
        colors[i + 1] = Math.min(1, c.g);
        colors[i + 2] = Math.min(1, c.b);
        colors[i + 3] = alpha;
      }
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 4));
    // Transparent for the feather, but depthWrite stays on and renderOrder
    // sits below the run ribbons so the opaque interior still occludes
    // correctly and never blends over the runs.
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: true });
    // Weather tints the terrain through material.color (warm in sun,
    // grey-dim under overcast/heavy snow); runs/cables stay untinted.
    this.terrainMat = mat;
    const terrain = new THREE.Mesh(geo, mat);
    terrain.renderOrder = 1;
    this.scene.add(terrain);
  }

  private buildRuns() {
    const byDiff = new Map<Diff, RibbonBatch>();
    const casingByDiff = new Map<Diff, RibbonBatch>();
    const pickByDiff = new Map<Diff, RibbonBatch>();
    const batchFor = (map: Map<Diff, RibbonBatch>, diff: Diff) => {
      let batch = map.get(diff);
      if (!batch) {
        batch = emptyBatch();
        map.set(diff, batch);
      }
      return batch;
    };
    RUNS.forEach((run, idx) => {
      const casing = batchFor(casingByDiff, run.diff);
      const batch = batchFor(byDiff, run.diff);
      const pick = batchFor(pickByDiff, run.diff);
      addRibbon(casing, run.pts, DIFF_WIDTH[run.diff] + CASING_EXTRA, 2.6, new THREE.Color("#ffffff"), idx);
      addRibbon(batch, run.pts, DIFF_WIDTH[run.diff], 3.4, new THREE.Color(DIFF_COLOR[run.diff]), idx);
      // Tap target stays generous even though the visible line narrowed:
      // a wider, coarser, invisible copy of the same smoothed centerline.
      addRibbon(pick, run.pts, DIFF_WIDTH[run.diff] + 20, 3.4, new THREE.Color("#ffffff"), idx, {
        caps: false,
        step: 32,
      });
    });
    const meshFor = (batch: RibbonBatch, mat: THREE.Material) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(batch.positions, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(batch.colors, 4));
      geo.setIndex(batch.indices);
      const mesh = new THREE.Mesh(geo, mat);
      // Width scaling rewrites positions in place; the batch always spans
      // the ski area, so frustum culling would never skip it anyway.
      mesh.frustumCulled = false;
      mesh.userData.faceRun = batch.faceRun;
      return mesh;
    };
    for (const [diff, batch] of casingByDiff) {
      const mesh = meshFor(
        batch,
        new THREE.MeshBasicMaterial({
          vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.85,
          polygonOffset: true, polygonOffsetFactor: -1, fog: false,
        }),
      );
      mesh.renderOrder = 2; // above feathered terrain, below run ribbons
      this.runCasingMeshes.set(diff, mesh);
      this.runBatches.push({ batch, mesh });
      this.scene.add(mesh);
    }
    for (const [diff, batch] of byDiff) {
      const mesh = meshFor(
        batch,
        new THREE.MeshBasicMaterial({
          vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.96,
          polygonOffset: true, polygonOffsetFactor: -2, fog: false,
        }),
      );
      mesh.renderOrder = 3;
      this.runMeshes.set(diff, mesh);
      this.runBatches.push({ batch, mesh });
      this.scene.add(mesh);
    }
    for (const [diff, batch] of pickByDiff) {
      const mesh = meshFor(batch, new THREE.MeshBasicMaterial({ visible: false }));
      this.runPickMeshes.set(diff, mesh);
      this.scene.add(mesh);
    }
  }

  /**
   * Zoom-tracked run width, in the same spirit as the cable width: at
   * overview distance (meters-per-pixel ≳ 8) ribbons narrow to 0.7x so the
   * network reads as fine ski-map lines; zooming in eases back to the full
   * schematic width. Positions are rewritten from each batch's spine data,
   * keeping every vertex draped on the terrain at its new offset.
   */
  private applyRunWidths(force = false) {
    const h = Math.max(1, this.container.clientHeight);
    const dist = this.camera.position.distanceTo(this.controls.target);
    const mpp = (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / h;
    if (!force && this.runMpp > 0 && Math.abs(mpp - this.runMpp) / this.runMpp < 0.04) return;
    this.runMpp = mpp;
    const scale = Math.max(0.7, Math.min(1, 1 - 0.11 * Math.log2(Math.max(mpp, 0.01) / 1.5)));
    if (!force && Math.abs(scale - this.runWidthScale) < 0.004) return;
    this.runWidthScale = scale;
    const batches = this.highlightBatch ? [...this.runBatches, this.highlightBatch] : this.runBatches;
    for (const { batch, mesh } of batches) {
      const attr = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const spine = batch.spine;
      for (let v = 0, s = 0; s < spine.length; v += 3, s += 6) {
        arr[v] = spine[s]! + spine[s + 2]! * scale;
        arr[v + 1] = spine[s + 4]! + spine[s + 5]! * scale;
        arr[v + 2] = spine[s + 1]! + spine[s + 3]! * scale;
      }
      attr.needsUpdate = true;
    }
  }

  private cablePath(liftPts: [number, number][]): { pts: THREE.Vector3[]; cum: number[]; total: number } {
    // 30m steps: fine enough that hiding alternate segments reads as a
    // clean dash on closed lifts.
    const dense = densify(liftPts, 30);
    const first = dense[0]!;
    const last = dense[dense.length - 1]!;
    const y0 = groundY(first[0], first[1]) + 16;
    const y1 = groundY(last[0], last[1]) + 16;
    const raw = dense.map(([x, z], i) => {
      const t = dense.length > 1 ? i / (dense.length - 1) : 0;
      const straight = y0 + (y1 - y0) * t;
      return Math.max(groundY(x, z) + 16, straight - Math.sin(t * Math.PI) * 6);
    });
    const smoothY = raw.map((_y, i) => {
      let s = 0, c = 0;
      for (let k = -2; k <= 2; k++) {
        const v = raw[i + k];
        if (v != null) { s += v; c++; }
      }
      const [x, z] = dense[i]!;
      return Math.max(s / c, groundY(x, z) + 13);
    });
    const pts = dense.map(([x, z], i) => new THREE.Vector3(x, smoothY[i]!, z));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + pts[i]!.distanceTo(pts[i - 1]!));
    return { pts, cum, total: cum[cum.length - 1] ?? 0 };
  }

  private buildLifts() {
    this.cablePaths = LIFTS.map((l) => this.cablePath(l.pts));

    // Cable segments as instanced cylinders, ski-map style: a bold red
    // line over a wider flat white casing ribbon laid just under it, so
    // white peeks out both sides as an outline that lifts the red off the
    // white snow and the run ribbons. (A wider casing *cylinder* swallows
    // the red line whole; the flat ribbon under the cable center is
    // depth-occluded by the red where they overlap and shows only as halo.)
    // Line style alone carries status — solid red = open, dashed faded
    // red = not open (incl. lifts absent from the board); no status dot
    // pill. Per-instance color/visibility is set in setLiftStatuses().
    // The scene is born dashed faded red: no lift may read as open
    // before the first fresh board response confirms it.
    const segLift: number[] = [];
    let segCount = 0;
    for (const path of this.cablePaths) segCount += Math.max(0, path.pts.length - 1);
    const cableGeo = new THREE.CylinderGeometry(1, 1, 1, 7, 1, true);
    cableGeo.translate(0, 0.5, 0);
    const cableMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
    const cables = new THREE.InstancedMesh(cableGeo, cableMat, segCount);
    const red = new THREE.Color(LIFT_LINE_COLOR);
    const white = new THREE.Color("#ffffff");
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    let si = 0;
    this.cablePaths.forEach((path, liftIdx) => {
      const type = LIFTS[liftIdx]?.type;
      const widthScale =
        type === "gondola" ? 1.3 : type === "chair_lift" ? 1 : type === "t-bar" ? 0.65 : 0.55;
      for (let i = 0; i < path.pts.length - 1; i++) {
        const a = path.pts[i]!;
        const b = path.pts[i + 1]!;
        dir.subVectors(b, a);
        const len = dir.length() || 1;
        q.setFromUnitVectors(up, dir.normalize());
        const horiz = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        this.cableSegs.push({
          lift: liftIdx,
          pos: a.clone(),
          end: b.clone(),
          perp: new THREE.Vector3(-(b.z - a.z) / horiz, 0, (b.x - a.x) / horiz),
          dir: new THREE.Vector3((b.x - a.x) / horiz, 0, (b.z - a.z) / horiz),
          quat: q.clone(),
          len,
          widthScale,
          dist: path.cum[i] ?? 0,
          // Born dashed (not open) until setLiftStatuses() confirms a
          // lift is open from a fresh board response.
          visible: (path.cum[i] ?? 0) % 125 < 85,
        });
        const fade = edgeFade((a.x + b.x) / 2, (a.z + b.z) / 2, 0.85);
        this.cableSegFade[si] = fade;
        cables.setColorAt(
          si,
          red.clone().lerp(white, 0.32).lerp(HAZE, (1 - fade) * 0.85),
        );
        segLift[si] = liftIdx;
        si++;
      }
    });
    // Casing ribbon: one quad per segment (alpha 0 = dash gap), positions
    // rebuilt in applyCableMatrices() as the zoom-tracked width changes.
    const casingGeo = new THREE.BufferGeometry();
    casingGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segCount * 4 * 3), 3));
    const casingColors = new Float32Array(segCount * 4 * 4);
    for (let i = 0; i < segCount; i++) {
      for (let v = 0; v < 4; v++) {
        const o = (i * 4 + v) * 4;
        casingColors[o] = 1;
        casingColors[o + 1] = 1;
        casingColors[o + 2] = 1;
        // Casing follows the initial dash: no halo in the gaps.
        casingColors[o + 3] = this.cableSegs[i]?.visible
          ? (this.cableSegFade[i] ?? 1)
          : 0;
      }
    }
    casingGeo.setAttribute("color", new THREE.BufferAttribute(casingColors, 4));
    const casingIdx: number[] = [];
    for (let i = 0; i < segCount; i++) {
      const a = i * 4;
      casingIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    casingGeo.setIndex(casingIdx);
    const casing = new THREE.Mesh(
      casingGeo,
      new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide, transparent: true,
        depthWrite: false, fog: false,
      }),
    );
    casing.frustumCulled = false;
    cables.userData.segLift = segLift;
    cables.name = "cables";
    casing.userData.segLift = segLift;
    casing.name = "cables-casing";
    this.cableMesh = cables;
    this.cableCasingMesh = casing;
    this.cableSegLift = segLift;
    casing.renderOrder = 5;
    cables.renderOrder = 6;
    this.liftGroup.add(casing, cables);
    this.applyCableMatrices(true);

    // Pylons
    const pylonGeo = new THREE.CylinderGeometry(1.7, 2.4, 27, 6);
    pylonGeo.translate(0, 13.5, 0);
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0xaeaeb2, roughness: 0.6, metalness: 0.4 });
    const pylons = new THREE.InstancedMesh(pylonGeo, pylonMat, PYLONS.length);
    PYLONS.forEach(([x, z], i) => {
      m.makeTranslation(x, groundY(x, z) - 2, z);
      pylons.setMatrixAt(i, m);
    });
    this.liftGroup.add(pylons);

    // Stations at chair/gondola endpoints (deduped)
    const stations: { x: number; z: number; angle: number; lift: number }[] = [];
    LIFTS.forEach((lift, liftIdx) => {
      if (lift.type !== "chair_lift" && lift.type !== "gondola") return;
      const ends: [[number, number], [number, number]] = [lift.pts[0]!, lift.pts[lift.pts.length - 1]!];
      const near: [number, number][] = [lift.pts[1] ?? ends[0], lift.pts[lift.pts.length - 2] ?? ends[1]];
      ends.forEach(([x, z], e) => {
        if (stations.some((s) => Math.hypot(s.x - x, s.z - z) < 70)) return;
        const [nx, nz] = near[e]!;
        stations.push({ x, z, angle: Math.atan2(nx - x, nz - z), lift: liftIdx });
      });
    });
    const stationGeo = new THREE.BoxGeometry(30, 13, 20);
    const stationMat = new THREE.MeshStandardMaterial({ color: 0xd8dbe0, roughness: 0.85 });
    const stationMesh = new THREE.InstancedMesh(stationGeo, stationMat, stations.length);
    const eul = new THREE.Euler();
    stations.forEach((s, i) => {
      eul.set(0, s.angle, 0);
      q.setFromEuler(eul);
      m.compose(new THREE.Vector3(s.x, groundY(s.x, s.z) + 6, s.z), q, new THREE.Vector3(1, 1, 1));
      stationMesh.setMatrixAt(i, m);
    });
    stationMesh.userData.stationLift = stations.map((s) => s.lift);
    stationMesh.name = "stations";
    this.liftGroup.add(stationMesh);

    // Cabins / chairs
    let gondolaCount = 0;
    let chairCount = 0;
    LIFTS.forEach((lift, liftIdx) => {
      if (lift.type !== "gondola" && lift.type !== "chair_lift") return;
      const gondola = lift.type === "gondola";
      const total = this.cablePaths[liftIdx]!.total;
      const count = Math.max(4, Math.min(gondola ? 14 : 16, Math.round(total / (gondola ? 330 : 250))));
      for (let i = 0; i < count; i++) {
        this.cabins.push({
          lift: liftIdx,
          t: (total * i) / count,
          dir: i % 2 === 0 ? 1 : -1,
          speed: gondola ? 6.2 : 5,
          gondola,
          slot: gondola ? gondolaCount++ : chairCount++,
        });
      }
    });
    const gondolaGeo = new THREE.BoxGeometry(9.5, 9, 9.5);
    const gondolaMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, roughness: 0.45, metalness: 0.15 });
    this.gondolaMesh = new THREE.InstancedMesh(gondolaGeo, gondolaMat, Math.max(1, gondolaCount));
    const chairGeo = new THREE.BoxGeometry(7.5, 3.2, 3.4);
    const chairMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3c, roughness: 0.7 });
    this.chairMesh = new THREE.InstancedMesh(chairGeo, chairMat, Math.max(1, chairCount));
    this.liftGroup.add(this.gondolaMesh, this.chairMesh);
    this.scene.add(this.liftGroup);
  }

  /**
   * (Re)build cable matrices + casing ribbon at a near-constant screen
   * width: printed ski maps draw lifts ~2.5px wide whatever the zoom, so
   * the world radius tracks meters-per-pixel at the orbit target (clamped
   * so close-ups stay cable-like and the overview stays bold). The white
   * casing ribbon is ~1px wider per side than the red and lies just under
   * the cable center, so depth hides its middle behind the red cylinder
   * and only the white halo shows. Hidden segments (dash gaps) collapse
   * the red to zero scale; their casing alpha is zeroed in
   * setLiftStatuses().
   */
  private applyCableMatrices(force = false) {
    if (!this.cableMesh || !this.cableCasingMesh) return;
    const h = Math.max(1, this.container.clientHeight);
    const dist = this.camera.position.distanceTo(this.controls.target);
    const mpp = (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / h;
    if (!force && this.cableMpp > 0 && Math.abs(mpp - this.cableMpp) / this.cableMpp < 0.04) return;
    this.cableMpp = mpp;
    const redR = Math.max(2.6, Math.min(30, 1.35 * mpp));
    const halo = Math.max(1.6, Math.min(16, 1.0 * mpp));
    const m = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    const casingPos = this.cableCasingMesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    this.cableSegs.forEach((seg, si) => {
      const r = redR * seg.widthScale;
      if (!seg.visible) {
        scale.set(0.0001, 0.0001, 0.0001);
      } else {
        scale.set(r, seg.len, r);
      }
      m.compose(seg.pos, seg.quat, scale);
      this.cableMesh?.setMatrixAt(si, m);
      // Casing quad: extended a little along the line so joints overlap
      // instead of leaving notches at bends.
      const hw = r + halo;
      const ext = hw * 0.55;
      const yOff = -r * 0.45;
      const corners: [THREE.Vector3, number, number][] = [
        [seg.pos, -ext, -hw],
        [seg.pos, -ext, hw],
        [seg.end, ext, -hw],
        [seg.end, ext, hw],
      ];
      corners.forEach(([c, along, side], v) => {
        casingPos.setXYZ(
          si * 4 + v,
          c.x + seg.dir.x * along + seg.perp.x * side,
          c.y + yOff,
          c.z + seg.dir.z * along + seg.perp.z * side,
        );
      });
    });
    this.cableMesh.instanceMatrix.needsUpdate = true;
    casingPos.needsUpdate = true;
  }

  private liftEndpoint(namePart: string, top: boolean): [number, number] | null {
    const lift = LIFTS.find((l) => l.name.includes(namePart));
    if (!lift) return null;
    const a = lift.pts[0]!;
    const b = lift.pts[lift.pts.length - 1]!;
    const aTop = heightAt(a[0], a[1]) > heightAt(b[0], b[1]);
    return top === aTop ? a : b;
  }

  private buildLabels() {
    const font = "-apple-system,'SF Pro Text','Segoe UI',system-ui,sans-serif";
    const pois: { name: string; sub: string; x: number; z: number; dy?: number; maxDist?: number; priority: number; peak?: boolean }[] = [];
    const whistler = PEAKS.find((p) => p.name === "Whistler Mountain");
    const blackcomb = PEAKS.find((p) => p.name === "Blackcomb Peak");
    // Peak name+elevation outranks every lift pill, including the
    // two village gondola lowers (10000/9990); only a user-selected
    // lift (1e6) is placed earlier, and the peak then shifts aside
    // rather than disappearing (see Label.peak).
    if (whistler) pois.push({ name: "Whistler Peak", sub: `${whistler.ele}m`, x: whistler.x, z: whistler.z, priority: 20000, peak: true });
    if (blackcomb) pois.push({ name: "Blackcomb Peak", sub: `${blackcomb.ele}m`, x: blackcomb.x, z: blackcomb.z, priority: 19990, peak: true });
    const roundhouse = this.liftEndpoint("Whistler Village Gondola Upper", true);
    if (roundhouse) pois.push({ name: "Roundhouse", sub: "1,835m", x: roundhouse[0], z: roundhouse[1], maxDist: 14000, priority: 72 });
    const rendezvous = this.liftEndpoint("Blackcomb Gondola Upper", true);
    if (rendezvous) pois.push({ name: "Rendezvous", sub: "1,860m", x: rendezvous[0], z: rendezvous[1], maxDist: 14000, priority: 72 });
    const village = this.liftEndpoint("Whistler Village Gondola Lower", false);
    if (village) pois.push({ name: "Whistler Village", sub: "675m", x: village[0], z: village[1], maxDist: 14000, priority: 70 });
    const creekside = this.liftEndpoint("Creekside Gondola", false);
    if (creekside) pois.push({ name: "Creekside", sub: "653m", x: creekside[0], z: creekside[1], maxDist: 14000, priority: 66 });
    for (const poi of pois) {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:0;top:0;text-align:center;" +
        `color:#1c1c1e;font:600 11px/1.25 ${font};letter-spacing:.01em;` +
        "text-shadow:0 0 3px #fff,0 0 6px #fff,0 1px 2px rgba(255,255,255,.9);white-space:nowrap;will-change:transform,opacity;transform-origin:0 0";
      el.innerHTML = `${poi.name}<br><span style="font-weight:500;color:#636366">${poi.sub}</span>` +
        `<div style="width:5px;height:5px;border-radius:50%;background:#ff9500;margin:2px auto 0;box-shadow:0 0 0 1.5px #fff"></div>`;
      // Peak labels paint above lift pills (DOM order alone would
      // put the later-created pills on top in any residual overlap).
      if (poi.peak) el.style.zIndex = "10";
      this.labelLayer.appendChild(el);
      this.labels.push({
        el,
        pos: new THREE.Vector3(poi.x, groundY(poi.x, poi.z) + (poi.dy ?? 70), poi.z),
        maxDist: poi.maxDist ?? 40000,
        priority: poi.priority,
        kind: "poi",
        liftIndex: null,
        peak: poi.peak ?? false,
        widthPx: poi.name.length * 6.4 + 10,
        heightPx: 34,
      });
    }

    // One horizontal pill per lift (original layout, restored
    // 2026-12-27 at the user's request — the along-the-cable slanted
    // pills of that morning read worse than the plain horizontal
    // nameplates). The pill sits on its own cable; name + wait
    // minutes when open, and board-confirmed not-open lifts carry
    // 暂停/关闭/待开放 after the name with a dashed pill border, so a
    // dashed line still says which lift it is and why it is dashed
    // (three states kept: solid red open / dashed amber hold /
    // dashed faded red closed). There is no separate base-station
    // chip — that doubled the label count and made the overview
    // unreadable. Distance tiers only gate eligibility (carpets
    // zoom-in only); collision culling in updateLabels() decides
    // how many names actually fit at each angle.
    //
    // Anchor choice: try several fractions along the cable and keep
    // the one farthest from every OTHER lift's line (so the pill never
    // sits on a crossing or a parallel neighbour), preferring
    // mid-cable and spacing from anchors already chosen. Gondolas
    // choose first, then chairs, then the rest.
    const segDist = (px: number, pz: number, a: [number, number], b: [number, number]) => {
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / len2));
      return Math.hypot(px - (a[0] + dx * t), pz - (a[1] + dz * t));
    };
    // The two village-base gondola lowers outrank every other lift
    // label (2026-12-27, user: 改一下优先级 whistler village gondola
    // lower, excalibur gondola lower): they pick their anchors first
    // and carry a collision priority far above other gondolas and
    // the not-open boost, so their pills always show and are never
    // culled. Only the two peak labels sit above them. The rest of
    // the scheme is unchanged.
    const topLabelRank = (name: string) =>
      name === "Whistler Village Gondola Lower" ? 0 :
      name === "Excalibur Gondola Lower" ? 1 : 2;
    const anchorOrder = LIFTS.map((lift, i) => ({ lift, i })).sort((a, b) => {
      const rank = (t: string) => (t === "gondola" ? 0 : t === "chair_lift" ? 1 : 2);
      return (
        topLabelRank(a.lift.name) - topLabelRank(b.lift.name) ||
        rank(a.lift.type) - rank(b.lift.type) ||
        b.lift.len - a.lift.len
      );
    });
    const chosenAnchors: [number, number][] = [];
    const anchorOf = new Map<number, { pos: THREE.Vector3; altPos: THREE.Vector3[] }>();
    for (const { lift, i: liftIdx } of anchorOrder) {
      const path = this.cablePaths[liftIdx];
      if (!path || path.total <= 0) continue;
      const fracs =
        lift.len < 220 ? [0.5] : [0.18, 0.26, 0.34, 0.42, 0.5, 0.58, 0.66, 0.74, 0.82];
      const scored: { frac: number; pos: THREE.Vector3; score: number }[] = [];
      for (const frac of fracs) {
        const cand = this.pointOnCable(liftIdx, path.total * frac);
        let clear = 460;
        LIFTS.forEach((other, oi) => {
          if (oi === liftIdx) return;
          for (let s = 0; s < other.pts.length - 1; s++) {
            const d = segDist(cand.pos.x, cand.pos.z, other.pts[s]!, other.pts[s + 1]!);
            if (d < clear) clear = d;
          }
        });
        let anchorGap = 700;
        for (const [ax, az] of chosenAnchors) {
          anchorGap = Math.min(anchorGap, Math.hypot(cand.pos.x - ax, cand.pos.z - az));
        }
        const score = clear + Math.min(anchorGap, 700) * 0.35 - Math.abs(frac - 0.47) * 220;
        scored.push({ frac, pos: cand.pos, score });
      }
      scored.sort((a, b) => b.score - a.score);
      // Primary anchor plus up to three fallbacks spaced along the
      // cable, so updateLabels() can slide the pill to a clear spot
      // at whatever angle the camera is at instead of hiding it.
      const picked: typeof scored = [];
      for (const cand of scored) {
        if (picked.every((p) => Math.abs(p.frac - cand.frac) >= 0.14)) picked.push(cand);
        if (picked.length >= 4) break;
      }
      const primary = picked[0];
      if (!primary) continue;
      for (const cand of picked) cand.pos.y += 14;
      anchorOf.set(liftIdx, {
        pos: primary.pos,
        altPos: picked.slice(1).map((cand) => cand.pos),
      });
      chosenAnchors.push([primary.pos.x, primary.pos.z]);
    }
    LIFTS.forEach((lift, liftIdx) => {
      const anchor = anchorOf.get(liftIdx);
      if (!anchor) return;
      const display = lift.name.replace(/ Chairlift$/, "");
      const phone = this.container.clientWidth < 520;
      // Original pill size and style (9px phone / 10px desktop,
      // semibold, thin pale-red border): the 12/11/10 bold
      // enlargement and the slanted layout of 2026-12-27 both read
      // worse on the phone and the user asked for the original
      // horizontal nameplates back （改回原来横版）, keeping only the
      // three lift states and their 暂停/关闭 suffix.
      const fontPx = phone ? 9 : 10;
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:0;top:0;white-space:nowrap;will-change:transform,opacity;transform-origin:0 0;" +
        `font:600 ${fontPx}px/1 ${font};color:#1c1c1e;letter-spacing:.01em;` +
        // Thin red border ties the pill to its red lift line;
        // setLiftStatuses() dashes it (amber for hold) when not open.
        "background:rgba(255,255,255,.94);border:1px solid rgba(190,18,28,.45);border-radius:999px;" +
        "padding:3px 8px;box-shadow:0 1px 4px rgba(28,28,30,.18);" +
        "display:flex;align-items:center;gap:4px";
      const nameEl = document.createElement("span");
      nameEl.textContent = display;
      const suffixEl = document.createElement("span");
      suffixEl.style.cssText = "font-weight:700;display:none";
      el.append(nameEl, suffixEl);
      this.labelLayer.appendChild(el);
      const priority =
        lift.name === "Whistler Village Gondola Lower" ? 10000 :
        lift.name === "Excalibur Gondola Lower" ? 9990 :
        lift.type === "gondola" ? 100 + lift.len / 120 :
        lift.type === "chair_lift" ? 58 + lift.len / 90 :
        lift.type === "t-bar" ? 44 : 12;
      // Distance tiers are eligibility only — collision culling does
      // the decluttering. The phone overview camera sits ~21km out,
      // so the old tiers (short chairs 16km, T-bars 13km) excluded
      // most Whistler-side chairs before collision ever ran and the
      // overview showed ~7 names (user screenshot 2026-12-27).
      // Now every chair/T-bar is eligible at overview and the greedy
      // placement keeps as many as actually fit; carpets stay
      // zoom-in only.
      const maxDist =
        lift.type === "gondola" ? 42000 :
        lift.type === "chair_lift" ? (lift.len >= 1700 ? 34000 : 26000) :
        lift.type === "t-bar" ? 20000 : 11000;
      const baseWidthPx = display.length * fontPx * 0.57 + 18;
      const label: Label = {
        el,
        pos: anchor.pos,
        altPos: anchor.altPos,
        top: topLabelRank(lift.name) < 2,
        maxDist,
        priority,
        kind: "lift",
        liftIndex: liftIdx,
        widthPx: baseWidthPx,
        heightPx: fontPx + 9,
        suffixEl,
        baseWidthPx,
        suffixCharPx: fontPx * 0.62,
        notOpen: false,
      };
      this.labels.push(label);
      this.liftLabels.set(liftIdx, label);
    });
  }

  // ---------- interaction ----------

  private onPointerDown = (e: PointerEvent) => {
    this.controls.autoRotate = false;
    this.tween = null;
    this.downAt = { x: e.clientX, y: e.clientY, time: performance.now() };
  };

  private onPointerUp = (e: PointerEvent) => {
    const down = this.downAt;
    this.downAt = null;
    if (!down) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 7) return;
    if (performance.now() - down.time > 450) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const runTargets = [...this.runPickMeshes.values()].filter((mesh) => mesh.visible);
    const runHits = ray.intersectObjects(runTargets, false);
    const firstRun = runHits[0];
    if (firstRun && firstRun.faceIndex != null) {
      const faceRun = firstRun.object.userData.faceRun as number[];
      const idx = faceRun[firstRun.faceIndex];
      if (idx != null) {
        this.cb.onPickRun(idx);
        return;
      }
    }
    if (this.liftGroup.visible) {
      const cables = this.liftGroup.getObjectByName("cables");
      const casing = this.liftGroup.getObjectByName("cables-casing");
      const stations = this.liftGroup.getObjectByName("stations");
      const targets = [cables, casing, stations].filter((o): o is THREE.Object3D => !!o);
      const hits = ray.intersectObjects(targets, false);
      const hit = hits[0];
      // Instanced cables/stations report instanceId; the casing ribbon
      // reports faceIndex (two triangles per segment).
      const hitSeg =
        hit?.instanceId ??
        (hit?.faceIndex != null ? Math.floor(hit.faceIndex / 2) : null);
      if (hit && hitSeg != null) {
        const map = (hit.object.userData.segLift ?? hit.object.userData.stationLift) as number[];
        const liftIdx = map[hitSeg];
        if (liftIdx != null) {
          this.cb.onPickLift(liftIdx);
          return;
        }
      }
    }
    this.cb.onPickRun(null);
  };

  // ---------- public controls ----------

  setRunsVisible(v: boolean) {
    for (const [diff, mesh] of this.runMeshes) {
      mesh.visible = v && (mesh.userData.diffOn !== false);
      const casing = this.runCasingMeshes.get(diff);
      if (casing) casing.visible = mesh.visible;
      const pick = this.runPickMeshes.get(diff);
      if (pick) pick.visible = mesh.visible;
    }
  }

  setDiffVisible(diff: Diff, v: boolean) {
    const mesh = this.runMeshes.get(diff);
    if (mesh) {
      mesh.userData.diffOn = v;
      mesh.visible = v;
      const casing = this.runCasingMeshes.get(diff);
      if (casing) casing.visible = v;
      const pick = this.runPickMeshes.get(diff);
      if (pick) pick.visible = v;
    }
  }

  setLiftsVisible(v: boolean) {
    this.liftGroup.visible = v;
    this.liftsVisible = v;
  }

  /**
   * Style every cable ski-map style from lift-board status, three
   * states: solid bold red = open, dashed amber = on hold （暂停， may
   * reopen — longer dashes so it also reads by pattern), dashed faded
   * red = closed/scheduled, lifts absent from the board, and null =
   * status not yet confirmed by a fresh board response (the scene is
   * born in this last state, so nothing reads open or on-hold before
   * the first fresh board). The name pill adds wait minutes after the
   * name when the board publishes them ("· 3 min"); a board-confirmed
   * not-open lift instead carries 暂停/关闭/待开放 with a dashed pill
   * border in the line's color, so a dashed line says which lift it
   * is and why it is dashed. Unconfirmed/absent lifts (loading, magic
   * carpets) get no status word — nothing is claimed early.
   * `statuses` is indexed like LIFTS.
   */
  setLiftStatuses(statuses: (LiftStatusInfo | null)[]) {
    if (this.cableMesh) {
      const color = new THREE.Color();
      const white = new THREE.Color("#ffffff");
      this.cableSegs.forEach((seg, si) => {
        const info = statuses[seg.lift];
        if (info?.status === "open") {
          color.set(LIFT_LINE_COLOR);
          seg.visible = true; // confirmed open: solid red
        } else if (info?.status === "hold") {
          color.set(LIFT_HOLD_COLOR); // on hold: dashed amber
          seg.visible = seg.dist % 160 < 105;
        } else {
          color.set(LIFT_LINE_COLOR);
          color.lerp(white, 0.32); // closed / unconfirmed: faded, dashed
          seg.visible = seg.dist % 125 < 85;
        }
        // Instance colors have no alpha; drift toward haze at the rim so
        // edge cables dissolve with the terrain instead of floating on it.
        color.lerp(HAZE, (1 - (this.cableSegFade[si] ?? 1)) * 0.85);
        this.cableMesh?.setColorAt(si, color);
      });
      if (this.cableMesh.instanceColor) this.cableMesh.instanceColor.needsUpdate = true;
      // Casing follows the dash: alpha 0 in the gaps, edge-feathered else.
      const casingColor = this.cableCasingMesh?.geometry.getAttribute("color") as
        | THREE.BufferAttribute
        | undefined;
      if (casingColor) {
        this.cableSegs.forEach((seg, si) => {
          const alpha = seg.visible ? (this.cableSegFade[si] ?? 1) : 0;
          for (let v = 0; v < 4; v++) casingColor.setW(si * 4 + v, alpha);
        });
        casingColor.needsUpdate = true;
      }
      this.applyCableMatrices(true);
    }
    const NOT_OPEN_WORD: Record<string, string> = {
      hold: "· 暂停",
      closed: "· 关闭",
      scheduled: "· 待开放",
    };
    for (const [liftIdx, label] of this.liftLabels) {
      const info = statuses[liftIdx];
      const notOpenWord = info != null ? NOT_OPEN_WORD[info.status] : undefined;
      const suffix =
        info != null && info.status === "open" && info.waitMin != null
          ? `· ${info.waitMin} min`
          : (notOpenWord ?? "");
      label.notOpen = notOpenWord != null;
      label.onHold = info?.status === "hold";
      label.el.style.borderStyle = label.notOpen ? "dashed" : "solid";
      label.el.style.borderColor = label.onHold
        ? "rgba(217,119,6,.75)"
        : "rgba(190,18,28,.45)";
      if (label.suffixEl) {
        label.suffixEl.textContent = suffix;
        label.suffixEl.style.display = suffix ? "" : "none";
        label.suffixEl.style.color =
          liftIdx === this.selectedLiftIndex
            ? "#fff"
            : label.onHold
              ? "#b25e09"
              : label.notOpen
                ? "#d61f26"
                : "";
      }
      label.widthPx =
        (label.baseWidthPx ?? label.widthPx) +
        (suffix ? suffix.length * (label.suffixCharPx ?? 7) + 4 : 0);
    }
  }

  /**
   * Snow heatmap overlay: a semi-transparent four-class tint
   * （粉雪/冰/普通/没雪） draped on the terrain just above its surface
   * but BELOW the run ribbons (renderOrder 3) and lift cables (5/6), so
   * opening it never covers difficulty colors or the red lift lines —
   * the base map (runs + lifts) stays fully readable through it.
   * Vertex colors interpolate between classes, giving the soft heatmap
   * blend; a little elevation noise breaks up perfect contour bands.
   * Pass null to hide. Run ribbons keep their difficulty colors always.
   */
  setSnowHeatmap(snow: SnowData | null) {
    if (!snow) {
      if (this.heatmapMesh) this.heatmapMesh.visible = false;
      return;
    }
    if (!this.terrainVerts.length) return;
    if (!this.heatmapMesh) {
      // Decimated grid (every 2nd terrain vertex, ~78m spacing): a soft
      // heatmap needs no full-resolution mesh, and this quarters the
      // transparent fill cost over the terrain.
      const step = 2;
      const axis: number[] = [];
      for (let i = 0; i < GRID; i += step) axis.push(i);
      if (axis[axis.length - 1] !== GRID - 1) axis.push(GRID - 1);
      this.heatmapVerts = [];
      for (const row of axis) for (const col of axis) this.heatmapVerts.push(row * GRID + col);
      const n = this.heatmapVerts.length;
      const positions = new Float32Array(n * 3);
      this.heatmapVerts.forEach((vi, i) => {
        const v = this.terrainVerts[vi]!;
        positions[i * 3] = v.x;
        positions[i * 3 + 1] = groundY(v.x, v.z) + 2.0; // above terrain, below run casing (2.6)
        positions[i * 3 + 2] = v.z;
      });
      const idx: number[] = [];
      const w = axis.length;
      for (let row = 0; row < w - 1; row++) {
        for (let col = 0; col < w - 1; col++) {
          const a = row * w + col;
          idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 4), 4));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          vertexColors: true, transparent: true, depthWrite: false,
          polygonOffset: true, polygonOffsetFactor: -1, fog: false,
        }),
      );
      mesh.renderOrder = 1.5; // above feathered terrain (1), below runs (3) and cables (5/6)
      mesh.frustumCulled = false;
      this.heatmapMesh = mesh;
      this.scene.add(mesh);
    }
    const attr = this.heatmapMesh.geometry.getAttribute("color") as THREE.BufferAttribute;
    const color = new THREE.Color();
    this.heatmapVerts.forEach((vi, i) => {
      const v = this.terrainVerts[vi]!;
      const horiz = Math.hypot(v.nx, v.nz);
      // North is -z: nz>0 faces south (sun), nz<0 faces north (shade).
      // Gentle slopes have no meaningful aspect, so scale exposure down.
      const sunExposure = horiz > 0.05 ? (v.nz / horiz) * Math.min(1, horiz / 0.35) : 0;
      const grad = Math.sqrt(Math.max(0, 1 - v.ny * v.ny)) / Math.max(v.ny, 0.15);
      const { cls } = classifySnow(
        { elevM: v.h + (hashNoise(v.x + 31000, v.z - 17000) - 0.5) * 110, sunExposure, grad },
        snow,
      );
      color.set(SNOW_CLASS_COLOR[cls]);
      attr.setXYZW(i, color.r, color.g, color.b, SNOW_CLASS_ALPHA[cls] * edgeFade(v.x, v.z, 0.8));
    });
    attr.needsUpdate = true;
    this.heatmapMesh.visible = true;
  }

  selectRuns(indices: number[]) {
    if (this.selectedLiftIndex != null) this.selectLift(null);
    this.clearHighlight();
    if (!indices.length) return;
    const batch = emptyBatch();
    for (const idx of indices) {
      const run = RUNS[idx];
      if (run) addRibbon(batch, run.pts, DIFF_WIDTH[run.diff] + 9, 5.2, new THREE.Color("#ffcc00"), idx);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(batch.positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(batch.colors, 4));
    geo.setIndex(batch.indices);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.55,
        depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, fog: false,
      }),
    );
    mesh.renderOrder = 4;
    mesh.frustumCulled = false;
    this.highlight.add(mesh);
    this.highlightBatch = { batch, mesh };
    this.applyRunWidths(true);
  }

  selectLift(index: number | null) {
    this.selectedLiftIndex = index;
    for (const label of this.labels) {
      if (label.kind !== "lift") continue;
      const active = label.liftIndex === index;
      label.el.style.background = active ? LIFT_LINE_COLOR : "rgba(255,255,255,.97)";
      label.el.style.color = active ? "#fff" : "#1c1c1e";
      if (label.suffixEl) {
        label.suffixEl.style.color = active
          ? "#fff"
          : label.onHold
            ? "#b25e09"
            : label.notOpen
              ? "#d61f26"
              : "";
      }
    }
    this.clearHighlight();
    if (index == null) return;
    const path = this.cablePaths[index];
    if (!path) return;
    const pts: [number, number][] = path.pts.map((p) => [p.x, p.z]);
    const batch = emptyBatch();
    // Drape highlight just under the cable using terrain-following ribbon at
    // cable height approx. Blue, so it reads as selection against the red
    // line. No smoothing: it must track the cable exactly.
    addRibbon(batch, pts, 13, 20, new THREE.Color("#007aff"), index, { smooth: false });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(batch.positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(batch.colors, 4));
    geo.setIndex(batch.indices);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.5,
        depthWrite: false, fog: false,
      }),
    );
    mesh.renderOrder = 4;
    mesh.frustumCulled = false;
    this.highlight.add(mesh);
    this.highlightBatch = { batch, mesh };
    this.applyRunWidths(true);
  }

  private clearHighlight() {
    this.highlightBatch = null;
    for (const child of [...this.highlight.children]) {
      const mesh = child as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      this.highlight.remove(child);
    }
  }

  flyTo(preset: Preset, instant = false) {
    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    const distScale = aspect < 0.75 ? 1.92 : aspect < 1.15 ? 1.16 : 1;
    const whistler = PEAKS.find((p) => p.name === "Whistler Mountain");
    const blackcomb = PEAKS.find((p) => p.name === "Blackcomb Peak");
    const village = this.liftEndpoint("Whistler Village Gondola Lower", false) ?? [0, 0];
    let target: THREE.Vector3;
    let offset: THREE.Vector3;
    // All offsets point north (-z, toward/above the village) so every
    // preset looks south at the ski faces the way you see them from town,
    // at a moderate oblique angle rather than straight down from the peaks.
    switch (preset) {
      case "whistler":
        target = new THREE.Vector3(whistler?.x ?? -2400, yOf(1750), whistler?.z ?? 1200);
        offset = new THREE.Vector3(-1300, 2700, -6400);
        break;
      case "blackcomb":
        target = new THREE.Vector3(blackcomb?.x ?? 2600, yOf(1850), blackcomb?.z ?? 200);
        offset = new THREE.Vector3(-2600, 2700, -6200);
        break;
      case "village":
        target = new THREE.Vector3(village[0], yOf(950), village[1]);
        offset = new THREE.Vector3(-1000, 1600, -4400);
        break;
      default:
        // The 0° angle: rotation limits are centered on this offset.
        target = new THREE.Vector3(-650, yOf(1520), -900);
        offset = OVERVIEW_OFFSET.clone();
    }
    const pos = target.clone().add(offsetAtZeroAzimuth(offset).multiplyScalar(distScale));
    if (instant) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    this.controls.autoRotate = false;
    this.tween = {
      t: 0, dur: 1.7,
      fromPos: this.camera.position.clone(), toPos: pos,
      fromTg: this.controls.target.clone(), toTg: target,
    };
  }

  // ---------- frame loop ----------

  private resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    if (this.snowMat) {
      this.snowMat.uniforms.uPixelRatio!.value = Math.min(window.devicePixelRatio, 2);
    }
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 0.75 ? 56 : 42;
    this.camera.updateProjectionMatrix();
  }

  private pointOnCable(liftIdx: number, dist: number): { pos: THREE.Vector3; tangent: THREE.Vector3 } {
    const path = this.cablePaths[liftIdx]!;
    const d = Math.max(0, Math.min(path.total, dist));
    let i = 1;
    while (i < path.cum.length - 1 && path.cum[i]! < d) i++;
    const a = path.pts[i - 1]!;
    const b = path.pts[i]!;
    const segLen = Math.max(1, path.cum[i]! - path.cum[i - 1]!);
    const t = (d - path.cum[i - 1]!) / segLen;
    return {
      pos: a.clone().lerp(b, t),
      tangent: b.clone().sub(a).normalize(),
    };
  }

  private updateCabins(dt: number) {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    for (const cabin of this.cabins) {
      const total = this.cablePaths[cabin.lift]!.total;
      cabin.t += cabin.dir * cabin.speed * dt;
      if (cabin.t > total) { cabin.t = total; cabin.dir = -1; }
      if (cabin.t < 0) { cabin.t = 0; cabin.dir = 1; }
      const { pos, tangent } = this.pointOnCable(cabin.lift, cabin.t);
      const perp = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      pos.addScaledVector(perp, cabin.dir > 0 ? 7.5 : -7.5);
      pos.y -= cabin.gondola ? 8 : 6.5;
      q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(tangent.x, 0, tangent.z).normalize());
      m.compose(pos, q, one);
      const mesh = cabin.gondola ? this.gondolaMesh : this.chairMesh;
      mesh?.setMatrixAt(cabin.slot, m);
    }
    if (this.gondolaMesh) this.gondolaMesh.instanceMatrix.needsUpdate = true;
    if (this.chairMesh) this.chairMesh.instanceMatrix.needsUpdate = true;
  }

  private updateLabels() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const v = new THREE.Vector3();
    const cam = this.camera.position;
    interface Cand { x: number; y: number; dist: number }
    interface Placed { label: Label; cands: Cand[] }
    const placed: Placed[] = [];
    for (const label of this.labels) {
      if (label.kind === "lift" && !this.liftsVisible) {
        label.el.style.opacity = "0";
        continue;
      }
      // Candidate anchors along the cable (primary first). Each is
      // projected and culled on its own, so a rotated view that
      // occludes or crowds the primary can still use a fallback.
      const anchors = label.altPos ? [label.pos, ...label.altPos] : [label.pos];
      const cands: Cand[] = [];
      for (const pos of anchors) {
        const dist = cam.distanceTo(pos);
        if (dist > label.maxDist) continue;
        v.copy(pos).project(this.camera);
        if (v.z > 1 || v.z < -1) continue; // behind camera
        const sx = (v.x * 0.5 + 0.5) * w;
        const sy = (-v.y * 0.5 + 0.5) * h;
        if (sx < -80 || sx > w + 80 || sy < -40 || sy > h + 40) continue;
        // Terrain occlusion: only a ridge standing well above the
        // sight line hides a lift pill (130m margin — the old 30m
        // culled names behind every shoulder at rotated angles,
        // 2026-12-27). POIs keep the tighter test; the two top
        // gondola lowers and the two peak labels are never
        // occlusion-culled (a summit name must survive every angle
        // the summit itself is on screen).
        if (!label.top && !label.peak) {
          const margin = label.kind === "lift" ? 130 : 30;
          let occluded = false;
          for (let s = 0.15; s < 0.9; s += 0.075) {
            const x = cam.x + (pos.x - cam.x) * s;
            const z = cam.z + (pos.z - cam.z) * s;
            const y = cam.y + (pos.y - cam.y) * s;
            if (groundY(x, z) > y + margin) { occluded = true; break; }
          }
          if (occluded) continue;
        }
        cands.push({ x: sx, y: sy, dist });
      }
      if (cands.length === 0) {
        label.el.style.opacity = "0";
        continue;
      }
      placed.push({ label, cands });
    }
    // Greedy declutter by priority (selected lift first, then
    // board-confirmed not-open lifts so a dashed line's name wins its
    // space). A pill whose primary anchor collides slides to its
    // next anchor along the cable; only when every anchor collides
    // does the name wait for a zoom-in.
    const effPriority = (label: Label) =>
      label.liftIndex != null && label.liftIndex === this.selectedLiftIndex
        ? 1e6
        : label.priority + (label.notOpen ? 26 : 0);
    placed.sort((a, b) => effPriority(b.label) - effPriority(a.label));
    // Placed pills as axis-aligned boxes (horizontal pills).
    interface Box { cx: number; cy: number; hw: number; hh: number }
    const taken: Box[] = [];
    const overlaps = (a: Box, b: Box) =>
      Math.abs(a.cx - b.cx) < a.hw + b.hw && Math.abs(a.cy - b.cy) < a.hh + b.hh;
    // Peak labels may shift in screen space around the summit
    // anchor (up first, then sideways) to dodge the one thing that
    // can be placed before them — a user-selected lift pill — or
    // each other; every other label tries only its anchor(s).
    const peakOffsets: [number, number][] = [
      [0, 0], [0, -36], [-58, -18], [58, -18], [-76, 12], [76, 12],
      [0, -68], [-92, -46], [92, -46], [0, 38],
    ];
    for (const { label, cands } of placed) {
      let drawn: { lx: number; y: number; scale: number; dist: number } | null = null;
      // One placement attempt at a screen position; reserves the
      // collision box and returns the drawn spot, or null on overlap
      // (unless force, for the never-culled labels).
      const attempt = (cand: Cand, dx: number, dy: number, force: boolean) => {
        // Lift pills shrink with camera distance so the phone
        // overview (camera ~21km out) is not dominated by full-size
        // pills; full size from village-zoom distances (~11km)
        // inward, where the names must be read at a glance.
        const scale =
          label.kind === "lift" ? Math.max(0.58, Math.min(1, 11500 / cand.dist)) : 1;
        // Collision box slightly tighter than the drawn pill
        // (0.92 width factor, ~1px padding instead of 5/4): pills
        // may sit close, even kiss edges, rather than vanish —
        // the old generous boxes culled most names at overview
        // (2026-12-27). The box uses the screen-clamped center
        // actually drawn, or clamping could slide a pill into its
        // neighbour.
        const hw = (label.widthPx / 2) * scale * 0.92 + 1;
        const hh = (label.heightPx / 2) * scale + 1;
        // Edge clamping uses the un-shrunk half width so the drawn
        // pill never clips off-screen (Kadenwood Gondola did).
        const hwEdge = (label.widthPx / 2) * scale + 2;
        const lx = Math.max(hwEdge, Math.min(w - hwEdge, cand.x + dx));
        // Peak text sits above its anchor dot (translate -130%), so
        // keep the anchor far enough from the top edge that the
        // name+elevation never clips off-screen.
        const ly = label.peak
          ? Math.max(label.heightPx * 1.35, Math.min(h - 4, cand.y + dy))
          : cand.y + dy;
        const box: Box =
          label.kind === "lift"
            ? { cx: lx, cy: ly, hw, hh }
            : { cx: lx, cy: ly - label.heightPx / 2, hw, hh: label.heightPx / 2 + 2 };
        if (!force && taken.some((t) => overlaps(box, t))) return null;
        taken.push(box);
        return { lx, y: ly, scale, dist: cand.dist };
      };
      for (const cand of cands) {
        const offsets = label.peak ? peakOffsets : [[0, 0] as [number, number]];
        for (const [dx, dy] of offsets) {
          drawn = attempt(cand, dx, dy, false);
          if (drawn) break;
        }
        if (drawn) break;
      }
      if (!drawn && (label.top || label.peak)) {
        // Guaranteed visible: both village gondola lowers and both
        // peak labels show even if every anchor/offset overlaps
        // something. Draw at the primary anchor and reserve its box
        // so later (lower-priority) labels still avoid it.
        drawn = attempt(cands[0]!, 0, 0, true);
      }
      if (!drawn) {
        label.el.style.opacity = "0";
        continue;
      }
      label.el.style.opacity = String(drawn.dist > 24000 ? 0.85 : 1);
      // Labels carry transform-origin:0 0, so translate(lx,y) scale
      // translate(-50%,-50%) puts the pill center exactly on
      // (lx, y) — the center the collision box above assumes.
      label.el.style.transform =
        label.kind === "lift"
          ? `translate(${drawn.lx.toFixed(1)}px, ${drawn.y.toFixed(1)}px) scale(${drawn.scale.toFixed(3)}) translate(-50%,-50%)`
          : `translate(${drawn.lx.toFixed(1)}px, ${drawn.y.toFixed(1)}px) translate(-50%,-130%)`;
    }
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.tween) {
      const tw = this.tween;
      tw.t += dt / tw.dur;
      const t = Math.min(1, tw.t);
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, ease);
      this.controls.target.lerpVectors(tw.fromTg, tw.toTg, ease);
      if (t >= 1) this.tween = null;
    }
    // keep the orbit target on the mountain
    const tg = this.controls.target;
    tg.x = Math.max(-WIDTH_M / 2, Math.min(WIDTH_M / 2, tg.x));
    tg.z = Math.max(-HEIGHT_M / 2, Math.min(HEIGHT_M / 2, tg.z));
    tg.y = Math.max(0, Math.min(3400, tg.y));
    this.controls.update();
    this.applyRunWidths();
    this.updateWeather(dt);
    if (this.liftGroup.visible) {
      this.applyCableMatrices();
      this.updateCabins(dt);
    }
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  };

  flyToPoint(x: number, z: number, elevM: number) {
    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    const distScale = aspect < 0.75 ? 1.4 : 1.1;
    const target = new THREE.Vector3(x, yOf(elevM), z);
    const pos = target
      .clone()
      .add(offsetAtZeroAzimuth(new THREE.Vector3(-900, 1800, -3700)).multiplyScalar(distScale));
    this.controls.autoRotate = false;
    this.tween = {
      t: 0, dur: 1.6,
      fromPos: this.camera.position.clone(), toPos: pos,
      fromTg: this.controls.target.clone(), toTg: target,
    };
  }

  azimuthDeg(): number {
    return THREE.MathUtils.radToDeg(this.controls.getAzimuthalAngle());
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.renderer.domElement.removeEventListener("pointerdown", this.onPointerDown);
    this.renderer.domElement.removeEventListener("pointerup", this.onPointerUp);
    this.controls.dispose();
    this.renderer.dispose();
    this.container.replaceChildren();
  }
}
