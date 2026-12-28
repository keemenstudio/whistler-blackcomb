import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { SkiScene, type Preset } from "./scene";
import {
  RUNS, LIFTS, OSM_DATE, DIFF_LABEL, DIFF_COLOR, LIFT_LINE_COLOR, LIFT_HOLD_COLOR,
  SNOW_CLASSES, SNOW_CLASS_LABEL, SNOW_CLASS_COLOR,
  boardEntryFor, applyVillageGondolaRule, scoreRun, classifyWeather, recommendMountain,
  bcRecMode, preOpenScoring, RESORT_OPEN_MINUTES, tomorrowSnowData, snowDataComplete, fetchSnowDirect,
  type Diff, type DisplayLiftEntry, type LiftStatus, type RunScore, type SnowData,
  type WeatherKind,
} from "./data";

type Selection =
  | { kind: "run"; name: string; indices: number[] }
  | { kind: "lift"; index: number }
  | null;

const DIFFS: Diff[] = ["green", "blue", "black", "red", "grey"];
const LIFT_LABEL: Record<string, string> = {
  gondola: "吊厢缆车",
  chair_lift: "吊椅缆车",
  "t-bar": "T 型拖牵",
  magic_carpet: "魔毯",
};

const fmtLen = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
const fmtTemp = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(1)}°C`);

const STATUS_LABEL: Record<LiftStatus, string> = {
  open: "开放",
  hold: "暂停",
  closed: "关闭",
  scheduled: "待开放",
  unknown: "未开放",
};
/** The three village gondolas summarized in the top card (lower segment
 *  queue). Blackcomb Gondola and Peak 2 Peak are left out: the official
 *  board rarely publishes wait minutes for them, while these three
 *  usually have them. Map name pills still show every lift's wait. */
const GONDOLA_SUMMARY = [
  { label: "Whistler", lower: "Whistler Village Gondola Lower", upper: "Whistler Village Gondola Upper" },
  { label: "Excalibur", lower: "Excalibur Gondola Lower", upper: "Excalibur Gondola Upper" },
  { label: "Creekside", lower: "Creekside Gondola", upper: null },
] as const;
const waitColor = (min: number) => (min <= 5 ? "#248a3d" : min <= 15 ? "#b25e09" : "#d70015");

/** Short names for the expanded queue grid (5 per row): board name -> cell
 *  label. Lower/Upper segments keep 下/上 so the two halves stay distinct. */
const WAIT_SHORT_NAME: Record<string, string> = {
  "Whistler Village Gondola Lower": "Whistler",
  "Whistler Village Gondola Upper": "Whistler 上",
  "Excalibur Gondola Lower": "Excalibur",
  "Excalibur Gondola Upper": "Excalibur 上",
  "Blackcomb Gondola Lower": "Blackcomb",
  "Blackcomb Gondola Upper": "Blackcomb 上",
  "Creekside Gondola": "Creekside",
  "Peak 2 Peak Gondola": "Peak 2 Peak",
  "Emerald 6 Express": "Emerald 6",
  "Harmony 6 Express": "Harmony 6",
  "Big Red Express": "Big Red",
  "Crystal Ridge Express": "Crystal",
  "Jersey Cream Express": "Jersey Cream",
  "7th Heaven Express": "7th Heaven",
  "Showcase T-Bar": "Showcase",
  "Showcase Quad": "Showcase",
  "Showcase Chair": "Showcase",
  "Bubly Tube Park": "Bubly Tube",
};
const shortLiftName = (name: string) =>
  WAIT_SHORT_NAME[name] ??
  name
    .replace(/ (Express|Chairlift|Gondola|Chair)$/, "")
    .replace(/ Lower$/, " 下")
    .replace(/ Upper$/, " 上");

/** Small stroke icons in the reference UI's style (no icon font dependency). */
function Icon({ d, size = 14 }: { d: string[]; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {d.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}
const ThermometerIcon = () => (
  <Icon d={["M14 4a2 2 0 0 0-4 0v9.3a4.5 4.5 0 1 0 4 0Z", "M12 9v7"]} />
);
const SnowflakeIcon = () => (
  <Icon
    d={[
      "M12 2v20M4 6l16 12M20 6L4 18",
      "M12 2l-2.5 2.5M12 2l2.5 2.5M12 22l-2.5-2.5M12 22l2.5-2.5",
    ]}
  />
);
const MountainIcon = () => <Icon d={["M3 19 9.5 7l3.5 5L15.5 9 21 19Z", "M9.5 7 8 9.5h3Z"]} />;

/** Weather tier icon （晴天/多云/阴天/雪天/大雪）, stroke style like the rest. */
const WEATHER_ICON_COLOR: Record<WeatherKind, string> = {
  sunny: "#f59e0b",
  partly: "#d97706",
  overcast: "#8e8e93",
  snow: "#38bdf8",
  heavySnow: "#0284c7",
};
function WeatherIcon({ kind, size = 16 }: { kind: WeatherKind; size?: number }) {
  const cloud = "M6.5 17.5h10.2a3.8 3.8 0 0 0 .6-7.55A5.4 5.4 0 0 0 6.9 11 3.4 3.4 0 0 0 6.5 17.5Z";
  const cloudHigh = "M6.5 15.5h10.2a3.8 3.8 0 0 0 .6-7.55A5.4 5.4 0 0 0 6.9 9 3.4 3.4 0 0 0 6.5 15.5Z";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={WEATHER_ICON_COLOR[kind]}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {kind === "sunny" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5 5l1.6 1.6M17.4 17.4 19 19M19 5l-1.6 1.6M6.6 17.4 5 19" />
        </>
      )}
      {kind === "partly" && (
        <>
          <circle cx="8" cy="8" r="3.2" />
          <path d="M8 2.2v1.6M2.2 8h1.6M3.9 3.9l1.1 1.1M12.1 3.9 11 5" />
          <path d="M9 20h8.2a3.4 3.4 0 0 0 .5-6.75A4.8 4.8 0 0 0 8.4 14.6 3 3 0 0 0 9 20Z" />
        </>
      )}
      {kind === "overcast" && <path d={cloud} />}
      {(kind === "snow" || kind === "heavySnow") && (
        <>
          <path d={cloudHigh} />
          {kind === "snow" ? (
            <path d="M8.5 18.6v.01M12 20.4v.01M15.5 18.6v.01" strokeWidth="2.8" />
          ) : (
            <path d="M7.5 18.4v.01M11 20.2v.01M14.5 18.4v.01M17.5 20.2v.01M9.2 21.6v.01" strokeWidth="2.8" />
          )}
        </>
      )}
    </svg>
  );
}
const GondolaIcon = () => (
  <Icon
    size={15}
    d={["M2 5 22 3", "M12 4.2V9", "M7 9h10l-1.2 9a2 2 0 0 1-2 1.8H10.2a2 2 0 0 1-2-1.8Z", "M7.6 13.5h8.8"]}
  />
);
const SearchIcon = () => <Icon size={15} d={["M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z", "m20 20-4.3-4.3"]} />;
const InfoIcon = () => (
  <Icon size={15} d={["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", "M12 11v5", "M12 8h.01"]} />
);
/** Chevron for the two collapsible top panels (snow + Gondola queue). */
const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={`ml-auto shrink-0 text-[var(--dim)] transition-transform ${open ? "rotate-180" : ""}`}
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);
/** Shared blue title style for both top panels. */
const PANEL_TITLE_CLS =
  "shrink-0 text-[11px] font-semibold tracking-wide text-[var(--accent)]";
/** Shared second-line summary style shown while a top panel is collapsed. */
const PANEL_SUMMARY_CLS =
  "mt-0.5 block truncate text-[13px] font-medium text-[var(--text)] tabular-nums";

/**
 * Scrollable middle of an expanded top panel. On short phones the panel is
 * height-capped (72dvh, and the column itself never exceeds the screen
 * minus the bottom legend/preset stack) and only this region scrolls:
 * the title row above and the refresh buttons below stay pinned and
 * reachable. flex-1 + min-h-0 on both the wrapper and the scroller is
 * what lets the region actually shrink below its content height inside
 * the capped card (without it the content sized the card and the swipe
 * had nowhere to go — user 2026-12-27: tab 里没法下滑，手机短就按不到
 * 刷新）. touch-pan-y + overscroll-contain + stopping touch/wheel
 * propagation keep the swipe inside the panel instead of
 * rotating/panning the 3D map behind it. A bottom fade with a chevron
 * hints at more content below and
 * disappears at the end, or when everything fits, so tall phones look
 * exactly as before (no visible scrollbar either way).
 */
/**
 * Next-24h hourly snowfall bars (Apple Weather precipitation style,
 * kept flat): blue bars scaled to the peak hour (min scale 1cm/h so
 * trace snow doesn't tower), hour ticks every 6 bars, peak + total in
 * the title row. Mini y-axis (user 2026-12-28: 加上 y axis，mini 的
 * 就行）: just three small cm/h ticks — scale top, half, 0 — with
 * light dashed gridlines at the top/half marks; height stays 44px.
 * One chart only, per user. Hidden when the snapshot predates the
 * hourly series.
 */
function HourlySnowChart({
  hourly,
  totalCm,
}: {
  hourly: { hour: number; cm: number }[];
  totalCm: number;
}) {
  if (!hourly.length) return null;
  const peak = Math.max(...hourly.map((h) => h.cm));
  const scale = Math.max(1, peak);
  const fmtTick = (v: number) => v.toFixed(1).replace(/\.0$/, "");
  const yTicks = [
    { label: `${fmtTick(scale)}cm/h`, className: "top-0" },
    { label: fmtTick(scale / 2), className: "top-1/2 -translate-y-1/2" },
    { label: "0", className: "bottom-0" },
  ];
  return (
    <div
      className="mt-2.5"
      role="img"
      aria-label={`未来24小时逐小时降雪预报，共 ${totalCm.toFixed(1)} 厘米，峰值每小时 ${peak.toFixed(1)} 厘米`}
    >
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-semibold">未来24小时降雪</span>
        <span className="tabular-nums text-[var(--dim)]">
          {peak > 0 ? `峰值 ${peak.toFixed(1)}cm/h · ` : ""}共 {totalCm.toFixed(1)}cm
        </span>
      </div>
      <div className="mt-1 flex gap-1">
        <div
          aria-hidden="true"
          className="relative h-11 w-9 shrink-0 text-[9px] leading-none tabular-nums text-[var(--dim)]"
        >
          {yTicks.map((t) => (
            <span key={t.label} className={`absolute right-0 ${t.className}`}>
              {t.label}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 border-t border-dashed border-[rgba(60,60,67,0.18)]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-1/2 border-t border-dashed border-[rgba(60,60,67,0.18)]"
          />
          <div className="relative flex h-11 items-end gap-[2px] border-b border-[rgba(60,60,67,0.25)]">
            {hourly.map((h, i) => (
              <div
                key={i}
                title={`${h.hour}:00 · ${h.cm.toFixed(1)}cm`}
                className="min-w-0 flex-1 rounded-t-[2px] bg-[var(--accent)]"
                style={{
                  height: h.cm > 0 ? `${Math.max(7, (h.cm / scale) * 100)}%` : 0,
                  opacity: h.cm > 0 ? 0.55 + 0.45 * (h.cm / scale) : 0,
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <div
        className="mt-0.5 grid pl-10"
        style={{ gridTemplateColumns: `repeat(${hourly.length}, 1fr)` }}
      >
        {hourly.map((h, i) => (
          <span
            key={i}
            className="overflow-visible whitespace-nowrap text-center text-[10px] tabular-nums text-[var(--dim)]"
          >
            {i % 6 === 0 ? `${h.hour}:00` : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

function PanelScroll({ label, children }: { label: string; children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () =>
      setMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 4);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, []);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollRef}
        aria-label={label}
        onTouchMove={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div>{children}</div>
      </div>
      {moreBelow && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex h-9 items-end justify-center bg-gradient-to-t from-white/95 via-white/60 to-transparent pb-0.5"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-[var(--dim)]"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
      )}
    </div>
  );
}

function groupIndices(name: string): number[] {
  const out: number[] = [];
  RUNS.forEach((r, i) => {
    if (r.name === name) out.push(i);
  });
  return out;
}

const NAMED_GROUPS = (() => {
  const map = new Map<string, number[]>();
  RUNS.forEach((r, i) => {
    if (!r.name) return;
    const arr = map.get(r.name) ?? [];
    arr.push(i);
    map.set(r.name, arr);
  });
  return [...map.entries()]
    .map(([name, indices]) => ({ name, indices, len: indices.reduce((s, i) => s + (RUNS[i]?.len ?? 0), 0) }))
    .sort((a, b) => a.name.localeCompare(b.name));
})();

export function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SkiScene | null>(null);
  const [sceneError, setSceneError] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
  // Base map = runs + lifts, both on by default. Snow is an optional
  // semi-transparent heatmap overlay on top of that base, off by default.
  const [runsOn, setRunsOn] = useState(true);
  const [liftsOn, setLiftsOn] = useState(true);
  const [snowOn, setSnowOn] = useState(false);
  const [diffOn, setDiffOn] = useState<Record<Diff, boolean>>({
    green: true, blue: true, black: true, red: true, grey: false,
  });
  const [snowPanelOpen, setSnowPanelOpen] = useState(false);
  // Both top panels (snow + Gondola queue) start collapsed to a title row
  // plus a one-line summary (saves phone space); tapping expands detail.
  const [gondolaPanelOpen, setGondolaPanelOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [preset, setPreset] = useState<Preset>("overview");
  const [azimuth, setAzimuth] = useState(0);

  const queryClient = useQueryClient();
  /** BC wall clock (permanent DST, UTC-7), ticked every 30s so the
   *  今日/明日推荐 flips at 15:30 / midnight without a reload and the
   *  closed-resort messaging follows the same clock. Never the phone's
   *  timezone. */
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30 * 1000);
    return () => clearInterval(timer);
  }, []);
  const recMode = bcRecMode(nowMs);
  const isTomorrow = recMode.mode === "tomorrow";

  const snow = useQuery({
    queryKey: ["snow"],
    queryFn: () => api.getSnowConditions({ force: false }),
    staleTime: 10 * 60 * 1000,
    // Keep the evening 明日 forecast fresh while the page stays open;
    // retry every 2 minutes while the snapshot is incomplete/stale
    // (share copies whose server fetch is failing must self-heal, not
    // sit on an old snapshot until the next half hour; faster retries
    // only deepen an upstream rate limit).
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && snowDataComplete(d.data) && !d.stale ? 30 * 60 * 1000 : 2 * 60 * 1000;
    },
  });
  const refreshSnow = useMutation({
    mutationFn: () => api.getSnowConditions({ force: true }),
    onSuccess: (data) => queryClient.setQueryData(["snow"], data),
    onError: () => {},
  });
  /**
   * Share-link safety net: a public copy can be stuck with an old-format
   * snapshot (no weather tier / past-48h / tomorrow fields) when its
   * server-side refresh keeps failing, which silently erased the 明日
   *推荐 on the share link. Open-Meteo allows browser-direct fetches
   * (CORS *), so when the server snapshot is incomplete or stale the
   * page fetches the same forecast itself and retries every 2 minutes.
   * Server data wins again as soon as it is complete and fresh.
   */
  const serverSnow = snow.data?.data ?? null;
  const serverSnowUsable = snowDataComplete(serverSnow) && !snow.data?.stale;
  const [directSnow, setDirectSnow] = useState<{ data: SnowData; fetchedAt: number } | null>(
    null,
  );
  const directAttemptRef = useRef(0);
  const needDirectSnow = !snow.isPending && !serverSnowUsable;
  const attemptDirectSnow = (force = false) => {
    if (!force && Date.now() - directAttemptRef.current < 90 * 1000) return;
    directAttemptRef.current = Date.now();
    fetchSnowDirect()
      .then((data) => setDirectSnow({ data, fetchedAt: Date.now() }))
      .catch(() => {});
  };
  useEffect(() => {
    if (!needDirectSnow) return;
    attemptDirectSnow();
    const timer = setInterval(() => attemptDirectSnow(), 2 * 60 * 1000);
    return () => clearInterval(timer);
    // attemptDirectSnow is stable enough (refs + setState only).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needDirectSnow]);
  const snowData = serverSnowUsable
    ? serverSnow
    : (directSnow?.data ?? serverSnow);
  const snowAsOf = serverSnowUsable
    ? (snow.data?.asOf ?? null)
    : directSnow
      ? new Date(directSnow.fetchedAt).toISOString()
      : (snow.data?.asOf ?? null);
  const snowStale = !serverSnowUsable && !directSnow && !!snow.data?.stale;

  const waits = useQuery({
    queryKey: ["lift-status"],
    queryFn: () => api.getLiftStatus({ force: false }),
    staleTime: 4 * 60 * 1000,
    // Retry every 2 minutes while the board is unavailable/stale so a
    // share copy (or a transient fetch failure) recovers on its own
    // without hammering status.live; steady state stays 5 minutes.
    refetchInterval: (query) => {
      const d = query.state.data;
      return d?.data && !d.stale ? 5 * 60 * 1000 : 2 * 60 * 1000;
    },
  });
  const [liftRefreshFailedAt, setLiftRefreshFailedAt] = useState(0);
  const refreshWaits = useMutation({
    mutationFn: () => api.getLiftStatus({ force: true }),
    onSuccess: (data) => queryClient.setQueryData(["lift-status"], data),
    onError: () => setLiftRefreshFailedAt(Date.now()),
  });
  /**
   * Conservative lift-status display: until a fresh board response has
   * arrived, every lift is shown as not open (dashed faded red, no wait
   * minutes). That covers first open, the 5-minute auto-refetch, manual
   * refresh, and stale/error fallbacks — cached "open" state must never
   * draw a solid line while newer status is still being fetched.
   */
  const liftStatusLoading = waits.isFetching || refreshWaits.isPending;
  const liftBoardFresh =
    waits.data?.data != null &&
    !waits.data.stale &&
    !waits.isError &&
    waits.dataUpdatedAt > liftRefreshFailedAt;
  const showLiftBoard = liftBoardFresh && !liftStatusLoading;
  const liftStatusUnavailable = !liftStatusLoading && !showLiftBoard;
  const boardByName = useMemo(() => {
    if (!showLiftBoard) return new Map<string, DisplayLiftEntry>();
    // Village gondola rule: Lower open => Upper shown open even when
    // the board lags it on hold (see applyVillageGondolaRule).
    return applyVillageGondolaRule(waits.data?.data?.lifts ?? []);
  }, [showLiftBoard, waits.data]);
  /** Board entry per OSM lift, indexed like LIFTS; null = board publishes none. */
  const liftEntries = useMemo(
    () => LIFTS.map((lift) => boardEntryFor(lift.name, boardByName)),
    [boardByName],
  );
  const gondolas = showLiftBoard && waits.data?.data
    ? GONDOLA_SUMMARY.map((g) => ({
        label: g.label,
        entry: boardByName.get(g.lower) ?? null,
      }))
    : null;
  const waitsCheckedAt = showLiftBoard
    ? (waits.data?.data?.checkedAt ?? waits.data?.asOf ?? null)
    : null;
  /** Expanded queue grid: every lift the board publishes wait minutes for
   *  (open only, same rule as the map pills), longest wait first, 5 per
   *  row. Unpublished waits are never estimated or listed; after close
   *  this is legitimately empty. */
  const waitGrid = useMemo(
    () =>
      [...boardByName.values()]
        .filter(
          (e): e is DisplayLiftEntry & { waitMin: number } =>
            e.status === "open" && e.waitMin != null,
        )
        .sort((a, b) => b.waitMin - a.waitMin || a.name.localeCompare(b.name)),
    [boardByName],
  );
  /**
   * Second-line queue summary shown while the Gondola panel is collapsed:
   * each gondola's wait minutes, or its status when not open / unpublished.
   * When the board itself is unavailable the line must still say something
   * true instead of vanishing into a generic error: after BC 15:30 the
   * resort is closed and lifts are not running, so say that (status still
   * auto-retrying in the background); during the day, say it is retrying.
   * The loading text only shows before the first board response, so the
   * 1-minute retries don't flicker the summary.
   */
  const liftBoardDegraded = isTomorrow
    ? "雪场已关闭 · 缆车未开放（状态更新中）"
    : recMode.bcMinutes < RESORT_OPEN_MINUTES
      ? "缆车未开（BC 8:30 后陆续开放）· 状态更新中"
      : "缆车状态更新中，暂按未开放显示";
  const gondolaSummary = gondolas
    ? gondolas
        .map((g) => {
          const value =
            g.entry && g.entry.waitMin != null && g.entry.status === "open"
              ? `${g.entry.waitMin}分钟`
              : STATUS_LABEL[g.entry?.status ?? "unknown"];
          return `${g.label} ${value}`;
        })
        .join(" · ")
    : waits.isPending || (liftStatusLoading && liftBoardFresh)
      ? "正在获取缆车状态…"
      : liftBoardDegraded;
  /** Live weather tier from alpine weather_code / snowfall / cloud cover;
   *  drives the sky, fog, light and falling snow in the scene. */
  const weather = useMemo(() => classifyWeather(snowData), [snowData]);
  /** Second-line snow summary shown while the snow panel is collapsed. */
  const snowSummary = snowData
    ? `${weather ? `${weather.label} · ` : ""}过去48h${snowData.snowfallPast48Cm != null ? `${Math.round(snowData.snowfallPast48Cm)}cm` : "—"} · 高山 ${fmtTemp(snowData.bands[2]?.tempNowC)}`
    : snow.isPending
      ? "正在获取雪况…"
      : "雪况暂时不可用，点开重试";

  const scores = useMemo<RunScore[] | null>(() => {
    if (!snowData) return null;
    return RUNS.map((r) => scoreRun(r, snowData));
  }, [snowData]);

  /**
   * 今日/明日推荐 (Whistler vs Blackcomb), merged into the snow panel —
   * no third top panel. The switch is BC time (permanent DST, UTC-7),
   * never the phone's timezone: BC 15:30 (resort closed) → 明日推荐 from
   * tomorrow's forecast with neutral lift/queue terms and no lift-board
   * requirement; pre-open 今日 (before opening is underway, capped
   * 09:00 BC — see preOpenScoring) → 今日推荐 from today's forecast,
   * also neutral lift/queue and no board requirement before 08:30, so
   * the all-closed early board can't tank the score; otherwise 今日推荐
   * from live data, which needs snow data plus a FRESH lift board
   * (while status is loading/stale there is no score at all, same
   * conservative rule as the cable styling, so a refresh never shows
   * a stale pick). The 30s BC tick above flips the mode at 15:30 /
   * midnight / 09:00 without a reload, and the 5-minute board refetch
   * flips pre-open → live once half the board is open.
   */
  // On the 15:30 / midnight flip, pull a fresh forecast so the new
  // mode scores current numbers, not the pre-flip snapshot.
  const prevRecModeRef = useRef(recMode.mode);
  useEffect(() => {
    if (prevRecModeRef.current === recMode.mode) return;
    prevRecModeRef.current = recMode.mode;
    api
      .getSnowConditions({ force: true })
      .then((data) => queryClient.setQueryData(["snow"], data))
      .catch(() => {});
  }, [recMode.mode, queryClient]);
  /** Tomorrow's forecast as SnowData, only when the snapshot's
   *  "tomorrow" is still BC tomorrow. */
  const tomorrowSnow = useMemo(
    () =>
      isTomorrow && snowData && snowData.tomorrowDate === recMode.tomorrowDate
        ? tomorrowSnowData(snowData)
        : null,
    [isTomorrow, snowData, recMode.tomorrowDate],
  );
  const tomorrowScores = useMemo<RunScore[] | null>(
    () => (tomorrowSnow ? RUNS.map((r) => scoreRun(r, tomorrowSnow)) : null),
    [tomorrowSnow],
  );
  /** Pre-open 今日 forecast scoring (see preOpenScoring in data.ts).
   *  Board evidence uses the last fresh response even mid-refetch so
   *  the score doesn't flicker off every 5 minutes; a failed refresh
   *  clears liftBoardFresh and the conservative rule returns. */
  const preOpen =
    !isTomorrow &&
    preOpenScoring({
      bcMinutes: recMode.bcMinutes,
      board: liftBoardFresh ? (waits.data?.data?.lifts ?? null) : null,
    });
  const recommendation = useMemo(() => {
    if (isTomorrow) {
      return tomorrowSnow && tomorrowScores
        ? recommendMountain({
            snow: tomorrowSnow,
            scores: tomorrowScores,
            liftEntries: [],
            mode: "tomorrow",
          })
        : null;
    }
    if (preOpen) {
      return snowData && scores
        ? recommendMountain({
            snow: snowData,
            scores,
            liftEntries: [],
            mode: "today",
            preOpen: true,
          })
        : null;
    }
    return snowData && scores && showLiftBoard
      ? recommendMountain({ snow: snowData, scores, liftEntries, mode: "today" })
      : null;
  }, [isTomorrow, tomorrowSnow, tomorrowScores, preOpen, snowData, scores, showLiftBoard, liftEntries]);
  /** Collapsed snow-panel suffix: 「今日选择 Blackcomb 8.5」 /
   *  「明日选择 Blackcomb 8.5」 (winner only, 10-point score; both
   *  scores show in the expanded panel). */
  const recDayLabel = isTomorrow ? "明日" : "今日";
  // Never let the recommendation silently disappear from the collapsed
  // line (the share-link complaint): while its inputs are still being
  // fetched/retried, the suffix says so.
  const recSuffix = recommendation
    ? recommendation.winner
      ? `${recDayLabel}选择 ${recommendation.winner === "blackcomb" ? "Blackcomb" : "Whistler"} ${recommendation.totals[recommendation.winner].toFixed(1)}`
      : `${recDayLabel}两边接近 ${recommendation.totals.whistler.toFixed(1)}·${recommendation.totals.blackcomb.toFixed(1)}`
    : snowData
      ? `${recDayLabel}推荐更新中…`
      : null;
  /** Tomorrow forecast inputs shown under the 明日 scores. */
  const tomorrowForecastLine =
    isTomorrow && snowData && snowData.tomorrowDate === recMode.tomorrowDate
      ? [
          snowData.tomorrowSnowfallCm != null
            ? `明日新雪${snowData.tomorrowEstimated ? "约" : ""} ${snowData.tomorrowSnowfallCm}cm（今晚到明天下午${snowData.tomorrowEstimated ? "，按上次数据估算，刷新重试中" : ""}）`
            : null,
          snowData.tomorrowFreezingLevelM != null
            ? `冻结线 ${Math.round(snowData.tomorrowFreezingLevelM)}m`
            : null,
          `高山 ${fmtTemp(snowData.bands[2]?.tomorrowTempC)}`,
          snowData.bands[2]?.tomorrowWindKmh != null
            ? `风 ${Math.round(snowData.bands[2].tomorrowWindKmh)}${snowData.bands[2].tomorrowGustKmh != null ? `/${Math.round(snowData.bands[2].tomorrowGustKmh)}` : ""}km/h`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  /**
   * Layer toggles with a no-blank-map invariant: runs and lifts are the
   * base map, snow is only an overlay. Turning off the last base layer
   * while the heatmap isn't actually showing auto-restores the other
   * base layer (so the tap switches base instead of emptying the map);
   * with the heatmap on, both base layers may be off. Turning the
   * heatmap off with no base layer showing restores runs + lifts.
   */
  const heatmapShowing = snowOn && snowData != null;
  const toggleRuns = () => {
    if (runsOn && !liftsOn && !heatmapShowing) setLiftsOn(true);
    setRunsOn((v) => !v);
  };
  const toggleLifts = () => {
    if (liftsOn && !runsOn && !heatmapShowing) setRunsOn(true);
    setLiftsOn((v) => !v);
  };
  const toggleSnow = () => {
    if (snowOn && !runsOn && !liftsOn) {
      setRunsOn(true);
      setLiftsOn(true);
    }
    setSnowOn((v) => !v);
  };

  // Scene lifecycle
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let scene: SkiScene | null = null;
    try {
      scene = new SkiScene(container, {
        onPickRun: (idx) => {
          if (idx == null) {
            setSelection(null);
            return;
          }
          const run = RUNS[idx];
          if (!run) return;
          setSelection(
            run.name
              ? { kind: "run", name: run.name, indices: groupIndices(run.name) }
              : { kind: "run", name: "未命名雪道", indices: [idx] },
          );
        },
        onPickLift: (idx) => {
          if (idx != null) setSelection({ kind: "lift", index: idx });
        },
      });
      sceneRef.current = scene;
      sceneRef.current.setDiffVisible("grey", false);
    } catch (err) {
      setSceneError(err instanceof Error ? err.message : "3D 场景初始化失败");
    }
    const timer = window.setInterval(() => {
      const sc = sceneRef.current;
      if (sc) setAzimuth(sc.azimuthDeg());
    }, 250);
    return () => {
      window.clearInterval(timer);
      scene?.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setRunsVisible(runsOn);
  }, [runsOn]);
  useEffect(() => {
    sceneRef.current?.setLiftsVisible(liftsOn);
  }, [liftsOn]);
  useEffect(() => {
    // liftEntries is empty until a fresh board response arrives (see
    // showLiftBoard), so first open and every refresh start from all
    // lifts "unknown" — dashed faded red — and only switch to the real
    // open/not-open styling once the latest status is in. A lift absent
    // from a loaded board is likewise "unknown"; no separate tier.
    sceneRef.current?.setLiftStatuses(
      liftEntries.map((e) =>
        e
          ? { status: e.status, waitMin: e.waitMin }
          : { status: "unknown" as const, waitMin: null },
      ),
    );
  }, [liftEntries]);
  useEffect(() => {
    for (const d of DIFFS) sceneRef.current?.setDiffVisible(d, diffOn[d] && runsOn);
  }, [diffOn, runsOn]);
  useEffect(() => {
    // Heatmap overlay only; runs keep difficulty colors, lifts stay red.
    sceneRef.current?.setSnowHeatmap(snowOn ? snowData : null);
  }, [snowOn, snowData]);
  useEffect(() => {
    // Sky/fog/light/snowfall follow the live weather tier; alpine wind
    // drifts the flakes. Null (no data yet) keeps the neutral default.
    sceneRef.current?.setWeather(
      weather?.kind ?? null,
      snowData?.bands[2]?.windNowKmh ?? null,
      snowData?.windDirectionNowDeg ?? null,
    );
  }, [weather, snowData]);
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (selection?.kind === "run") scene.selectRuns(selection.indices);
    else if (selection?.kind === "lift") scene.selectLift(selection.index);
    else scene.selectRuns([]);
  }, [selection]);

  const goPreset = (p: Preset) => {
    setPreset(p);
    sceneRef.current?.flyTo(p);
  };

  const pickSearchResult = (name: string, indices: number[]) => {
    setSelection({ kind: "run", name, indices });
    setSearchOpen(false);
    setQuery("");
    let x = 0, z = 0, n = 0, elev = 0;
    for (const i of indices) {
      const run = RUNS[i];
      if (!run) continue;
      for (const [px, pz] of run.pts) { x += px; z += pz; n++; }
      elev += (run.top + run.bot) / 2;
    }
    if (n > 0) sceneRef.current?.flyToPoint(x / n, z / n, elev / indices.length);
  };

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAMED_GROUPS.slice(0, 8);
    return NAMED_GROUPS.filter((g) => g.name.toLowerCase().includes(q)).slice(0, 10);
  }, [query]);

  const runDetail = useMemo(() => {
    if (selection?.kind !== "run") return null;
    const segs = selection.indices.map((i) => RUNS[i]).filter((r) => r != null);
    if (!segs.length) return null;
    const longest = segs.reduce((a, b) => (b.len > a.len ? b : a));
    const totalLen = segs.reduce((s, r) => s + r.len, 0);
    const score = scores
      ? Math.round(
          selection.indices.reduce((s, i) => s + (scores[i]?.score ?? 50) * (RUNS[i]?.len ?? 0), 0) /
            Math.max(1, totalLen),
        )
      : null;
    const longestIdx = selection.indices[segs.indexOf(longest)] ?? selection.indices[0] ?? 0;
    return {
      name: selection.name,
      diff: longest.diff,
      segCount: segs.length,
      totalLen,
      top: Math.max(...segs.map((r) => r.top)),
      bot: Math.min(...segs.map((r) => r.bot)),
      pitch: Math.round(segs.reduce((s, r) => s + r.pitch * r.len, 0) / Math.max(1, totalLen)),
      maxPitch: Math.max(...segs.map((r) => r.maxPitch)),
      aspect: longest.aspect,
      score,
      scoreInfo: scores?.[longestIdx] ?? null,
    };
  }, [selection, scores]);

  const liftDetail = selection?.kind === "lift" ? LIFTS[selection.index] : null;

  const chipBtn = (active: boolean) =>
    `inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium backdrop-blur shadow-[0_2px_10px_rgba(28,28,30,0.08)] transition-colors ${
      active ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"
    }`;
  /**
   * Layer toggles: separate blue capsule buttons with a gap between them
   * (selected = saturated blue with white text, unselected = white).
   * Runs + lifts are the base map; snow is the heatmap overlay (see the
   * no-blank-map invariant in toggleRuns/toggleLifts/toggleSnow).
   */
  const layerBtn = (active: boolean) =>
    `inline-flex items-center justify-center rounded-full px-4 py-2 text-[15px] font-medium backdrop-blur shadow-[0_2px_10px_rgba(28,28,30,0.10)] transition-colors ${
      active
        ? "bg-[var(--accent)] text-[var(--on-accent)]"
        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
    }`;
  const cardCls =
    "rounded-[20px] border border-[var(--border)] bg-[var(--surface)] backdrop-blur shadow-[0_4px_24px_rgba(28,28,30,0.08)]";

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* z-0 traps the map labels (peak labels carry z-index:10 inside
          the label layer) below every UI panel at z-20+. */}
      <div ref={containerRef} className="absolute inset-0 z-0" aria-label="Whistler Blackcomb 3D 滑雪地图" />

      {sceneError && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-6 text-center">
          <p className="text-sm text-[var(--dim)]">3D 地图加载失败：{sceneError}。请换一个浏览器或设备再试。</p>
        </div>
      )}

      {/* Top bar: snow summary + layer toggles */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-full flex-wrap content-start items-start gap-2 p-3 pt-safe">
        {/* Column cap reserves room for the bottom legend/preset stack
            (~11.5rem on phones where it wraps to several rows) so an
            expanded panel's pinned refresh row can never slide under
            it on a short phone; the scrollable middle absorbs the rest. */}
        <div className="pointer-events-auto flex max-h-[calc(100dvh_-_var(--twsa-safe-area-inset-top,0px)_-_11.5rem)] min-h-0 w-[min(92vw,430px)] flex-col sm:max-h-[calc(100dvh_-_var(--twsa-safe-area-inset-top,0px)_-_7.5rem)]">
          {/* One card per panel (same structure as the Gondola panel below):
              header button + expanded detail live inside this single card. */}
          <div
            aria-label="WHISTLER BLACKCOMB · 雪况"
            className={`flex min-h-0 flex-col px-4 ${snowPanelOpen ? "max-h-[72dvh] py-3" : "shrink-0 py-2.5"} ${cardCls}`}
          >
          <button
            type="button"
            aria-label={snowPanelOpen ? "收起雪况面板" : "展开雪况面板"}
            aria-expanded={snowPanelOpen}
            onClick={() => setSnowPanelOpen((v) => !v)}
            className="block w-full shrink-0 text-left"
          >
            <span className="flex items-start gap-2">
              <span className="min-w-0">
                <span className={PANEL_TITLE_CLS}>WHISTLER BLACKCOMB · 雪况</span>
                {snowPanelOpen && (
                  <span className="mt-0.5 block text-[11px] text-[var(--dim)]">Whistler, BC · Canada</span>
                )}
              </span>
              {snowPanelOpen && (
              <span className="ml-auto flex shrink-0 flex-col items-end gap-1">
                <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.06] px-2 py-0.5 text-[11px] font-medium text-[var(--dim)]">
                  {weather ? (
                    <>
                      <WeatherIcon kind={weather.kind} size={13} />
                      {weather.label}
                    </>
                  ) : (
                    "当前雪况"
                  )}
                </span>
                {snowAsOf && (
                  <span className="text-[11px] text-[var(--dim)] tabular-nums">
                    {new Date(snowAsOf).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} 更新
                  </span>
                )}
              </span>
              )}
              <ChevronIcon open={snowPanelOpen} />
            </span>
            {!snowPanelOpen && (
              <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] font-medium text-[var(--text)] tabular-nums sm:text-[13px]">
                {weather && <WeatherIcon kind={weather.kind} size={15} />}
                <span>{snowSummary}</span>
                {recSuffix && (
                  <span className="shrink-0 font-semibold text-[var(--accent)]">· {recSuffix}</span>
                )}
              </span>
            )}
            {snowPanelOpen && (snowData ? (
              <span className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] font-medium tabular-nums sm:gap-x-3.5 sm:text-sm">
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[var(--accent)]"><SnowflakeIcon /></span>
                  过去48h积雪 {snowData.snowfallPast48Cm != null ? `${snowData.snowfallPast48Cm}cm` : "—"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[var(--accent)]"><SnowflakeIcon /></span>
                  未来24h预报 {snowData.snowfallNext24Cm}cm
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[var(--accent)]"><MountainIcon /></span>
                  高山 {fmtTemp(snowData.bands[2]?.tempNowC)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-[var(--accent)]"><ThermometerIcon /></span>
                  冻结线 {snowData.freezingLevelNowM != null ? `${Math.round(snowData.freezingLevelNowM)}m` : "—"}
                </span>
              </span>
            ) : (
              <span className="mt-1.5 block text-sm font-medium">
                {snow.isPending ? "正在获取雪况…" : "雪况暂时不可用，点开重试"}
              </span>
            ))}
          </button>

          {snowPanelOpen && (
            <>
            <PanelScroll label="雪况详情，可上下滑动">
            <div className="mt-2.5">
              {snowData ? (
                <>
                  {/* Slimmed panel: one weather line (tier + cloud/snowfall/
                      wind), then the recommendation. Past-48h + next-24h
                      snow / alpine temp / freezing level (last, per user)
                      sit in the header chips. */}
                  <div className="flex items-center gap-2 text-[13px] tabular-nums">
                    {weather && <WeatherIcon kind={weather.kind} size={17} />}
                    <span className="shrink-0 font-semibold">{weather?.label ?? "当前天气"}</span>
                    <span className="min-w-0 truncate text-[var(--dim)]">
                      {[
                        weather?.cloudCoverPct != null ? `云量 ${Math.round(weather.cloudCoverPct)}%` : null,
                        weather?.snowfallCmH != null && weather.snowfallCmH > 0
                          ? `降雪 ${weather.snowfallCmH.toFixed(1)}cm/h`
                          : null,
                        snowData.bands[2]?.windNowKmh != null
                          ? `高山风 ${Math.round(snowData.bands[2].windNowKmh)}${snowData.bands[2].gustNowKmh != null ? `/${Math.round(snowData.bands[2].gustNowKmh)}` : ""}km/h`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>

                  <HourlySnowChart
                    hourly={snowData.hourlySnowfallNext24 ?? []}
                    totalCm={snowData.snowfallNext24Cm}
                  />

                  <div className="mt-3 border-t border-[var(--border)] pt-2.5">
                    {recommendation ? (
                      <>
                        <div className="text-sm font-semibold">{recommendation.headline}</div>
                        {/* One row of 10-point scores; higher mountain in
                            blue, the other in black. */}
                        <div className="mt-1.5 flex items-baseline gap-2 text-[15px] tabular-nums">
                          <span className={recommendation.winner === "whistler" ? "font-semibold text-[var(--accent)]" : "text-[var(--text)]"}>
                            Whistler <strong className="text-lg">{recommendation.totals.whistler.toFixed(1)}</strong> 分
                          </span>
                          <span className="text-[var(--dim)]">/</span>
                          <span className={recommendation.winner === "blackcomb" ? "font-semibold text-[var(--accent)]" : "text-[var(--text)]"}>
                            Blackcomb <strong className="text-lg">{recommendation.totals.blackcomb.toFixed(1)}</strong> 分
                          </span>
                        </div>
                        {recommendation.route && (
                          <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-[var(--accent)]">
                            {recommendation.route}
                          </p>
                        )}
                        {recommendation.note && (
                          <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-[var(--accent)]">
                            {recommendation.note}
                          </p>
                        )}
                        {tomorrowForecastLine && (
                          <p className="mt-1 text-[13px] tabular-nums text-[var(--text)]">
                            {tomorrowForecastLine}
                          </p>
                        )}
                        <ul className="mt-1.5 space-y-0.5 text-xs leading-relaxed text-[var(--dim)]">
                          {recommendation.reasons.map((r) => (
                            <li key={r}>· {r}</li>
                          ))}
                        </ul>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
                          {isTomorrow
                            ? "满分10分：缆车35% · 排队20%（未公布，中性分）· 雪质25% · 风/能见度10% · 地形10%，按明日预报评分。"
                            : recommendation.preOpen
                              ? "满分10分：缆车35% · 排队20%（未开/未公布，中性分）· 雪质25% · 风/能见度10% · 地形10%，按今日预报评分，开放过半后转实时。"
                              : "满分10分：缆车35% · 排队20% · 雪质25%（冰天 Whistler 加成）· 风/能见度10% · 地形10%，分高者为今日选择。"}
                        </p>
                      </>
                    ) : (
                      <p className="text-[13px] text-[var(--dim)]">
                        {isTomorrow
                          ? "明日推荐正在获取明天预报，自动重试中…"
                          : liftStatusLoading && liftBoardFresh
                            ? "今日推荐等缆车状态确认后显示…"
                            : "缆车状态更新中，今日推荐先不给分，自动重试中。"}
                      </p>
                    )}
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
                    {snowData.source === "met-norway"
                      ? "MET Norway 气象模型（备用源：无过去积雪/雪深，冻结线按分海拔气温估算，新雪按降水量 1mm≈1cm 换算）"
                      : snowData.source === "wttr-in"
                        ? "wttr.in 气象预报（备用源：山谷预报按海拔递减估算，无过去积雪/雪深，冻结线为估算）"
                        : snowData.source === "7timer"
                          ? "7Timer 气象预报（备用源：山谷预报按海拔递减估算，无过去积雪/雪深，冻结线为估算）"
                          : "Open-Meteo 气象模型"}
                    {snowAsOf ? ` · ${new Date(snowAsOf).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} 更新` : ""}
                    {snowStale
                      ? `（刷新失败${snow.data?.error ? `：${snow.data.error}` : ""}，显示上次数据，自动重试中）`
                      : ""}
                    ；雪质为模型推断，非雪面实测。
                  </p>
                </>
              ) : (
                <p className="text-sm text-[var(--dim)]">
                  {snow.isPending ? "正在获取雪况…" : `获取失败${snow.data?.error ? `：${snow.data.error}` : ""}。地图本身不受影响。`}
                </p>
              )}
              </div>
            </PanelScroll>
            <div className="mt-3 flex shrink-0 gap-2">
              <button
                type="button"
                aria-label="刷新雪况"
                  disabled={refreshSnow.isPending}
                  onClick={() => {
                    refreshSnow.mutate();
                    attemptDirectSnow(true);
                  }}
                  className="rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-60"
                >
                  {refreshSnow.isPending ? "刷新中…" : "刷新雪况"}
                </button>
                <button
                  type="button"
                  aria-label={snowOn ? "关闭雪况热力图层" : "打开雪况热力图层"}
                  onClick={toggleSnow}
                  className={chipBtn(snowOn)}
                >
                雪况热力{snowOn ? "开" : "关"}
              </button>
            </div>
            </>
          )}
          </div>

          <div
            aria-label="Gondola · 排队时间"
            className={`mt-2 flex min-h-0 flex-col px-4 ${gondolaPanelOpen ? "max-h-[72dvh] py-3" : "shrink-0 py-2.5"} ${cardCls}`}
          >
            <button
              type="button"
              aria-label={gondolaPanelOpen ? "收起 Gondola · 排队时间" : "展开 Gondola · 排队时间"}
              aria-expanded={gondolaPanelOpen}
              onClick={() => setGondolaPanelOpen((v) => !v)}
              className="block w-full shrink-0 text-left"
            >
              <span className="flex items-start gap-2">
                <span className={PANEL_TITLE_CLS}>Gondola · 排队时间</span>
                <ChevronIcon open={gondolaPanelOpen} />
              </span>
              {!gondolaPanelOpen && (
                <span className={PANEL_SUMMARY_CLS}>{gondolaSummary}</span>
              )}
            </button>
            {gondolaPanelOpen && (
              <PanelScroll label="缆车排队详情，可上下滑动">
              {gondolas ? (
              waitGrid.length > 0 ? (
                <div className="mt-2 grid grid-cols-5 gap-x-1 gap-y-2.5">
                  {waitGrid.map((e) => (
                    <div key={e.name} className="min-w-0">
                      <div
                        className="truncate text-[10px] leading-tight text-[var(--dim)]"
                        title={e.name}
                      >
                        {shortLiftName(e.name)}
                      </div>
                      <div
                        className="mt-0.5 text-[15px] font-bold leading-none tabular-nums"
                        style={{ color: waitColor(e.waitMin) }}
                      >
                        {e.waitMin}
                        <span className="ml-px text-[10px] font-medium">分</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-sm text-[var(--dim)]">
                  现在没有公布等待分钟的缆车（雪场未开/已关或官方未发布）
                </p>
              )
            ) : (
              <p className="mt-1 text-sm text-[var(--dim)]">
                {waits.isPending || (liftStatusLoading && liftBoardFresh)
                  ? "正在获取缆车状态，缆车暂按未开放显示…"
                  : isTomorrow
                    ? "雪场已关闭（BC 15:30 后），缆车未开放；官方状态更新中，自动重试。"
                    : "缆车状态更新中，暂按未开放显示，自动重试中，也可点刷新。"}
              </p>
              )}
              </PanelScroll>
            )}
            {gondolaPanelOpen && (
              <div className="mt-1 flex shrink-0 items-start gap-2">
                <p className="min-w-0 flex-1 text-[11px] leading-snug text-[var(--dim)]">
                  官方公布等待分钟的缆车都在这里（按等待从长到短），没公布的不列；
                  地图上缆车线：实线红=开放、虚线橙=暂停（on hold）、虚线淡红=未开放
                  {waitsCheckedAt
                    ? ` · ${new Date(waitsCheckedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} 更新`
                    : ""}
                  {liftStatusLoading && liftBoardFresh
                    ? " · 正在更新状态，暂按未开放显示"
                    : liftStatusUnavailable
                      ? isTomorrow
                        ? ` · 雪场已关闭，缆车未开放（状态更新中${waits.data?.error ? `：${waits.data.error}` : ""}）`
                        : ` · 状态更新中，暂按未开放显示${waits.data?.error ? `（${waits.data.error}）` : ""}`
                      : ""}
                </p>
                <button
                  type="button"
                  aria-label="刷新缆车等待时间"
                  disabled={liftStatusLoading}
                  onClick={() => refreshWaits.mutate()}
                  className="shrink-0 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-60"
                >
                  {liftStatusLoading ? "刷新中…" : "刷新排队时间"}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="pointer-events-auto ml-auto flex flex-col items-end gap-2">
          <div role="group" aria-label="图层开关" className="flex items-center gap-2">
            <button type="button" aria-label="切换雪道图层" aria-pressed={runsOn} onClick={toggleRuns} className={layerBtn(runsOn)}>
              雪道
            </button>
            <button type="button" aria-label="切换缆车图层" aria-pressed={liftsOn} onClick={toggleLifts} className={layerBtn(liftsOn)}>
              缆车
            </button>
            <button type="button" aria-label="切换雪况热力图层" aria-pressed={snowOn} onClick={toggleSnow} className={layerBtn(snowOn)}>
              雪况
            </button>
          </div>
          <div
            aria-label="指北针"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] backdrop-blur shadow-[0_4px_20px_rgba(28,28,30,0.10)]"
          >
            <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => {
                const a = (i * Math.PI) / 6;
                const long = i % 3 === 0;
                const r0 = long ? 13.5 : 15;
                return (
                  <line
                    key={i}
                    x1={18 + r0 * Math.sin(a)}
                    y1={18 - r0 * Math.cos(a)}
                    x2={18 + 16.5 * Math.sin(a)}
                    y2={18 - 16.5 * Math.cos(a)}
                    stroke="#c7c7cc"
                    strokeWidth={long ? 1.4 : 1}
                    strokeLinecap="round"
                  />
                );
              })}
              <g style={{ transform: `rotate(${azimuth}deg)`, transformOrigin: "18px 18px" }}>
                <polygon points="18,4.5 21,18 15,18" fill="#ff3b30" />
                <polygon points="18,31.5 21,18 15,18" fill="#d1d1d6" />
                <text x="18" y="15.5" textAnchor="middle" fontSize="7.5" fontWeight="800" fill="#000000">
                  N
                </text>
              </g>
              <circle cx="18" cy="18" r="1.6" fill="#636366" />
            </svg>
          </div>
        </div>
      </div>

      {/* Search */}
      {searchOpen && (
        <div className="absolute inset-x-0 top-0 z-30 flex justify-center p-3 pt-safe">
          <div className={`w-full max-w-md p-3.5 ${cardCls}`}>
            <div className="flex items-center gap-2">
              <input
                aria-label="搜索雪道名称"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索雪道，如 Peak to Creek"
                autoFocus
                className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-black/[0.045] px-3 py-2 text-sm text-[var(--text)] outline-none placeholder:text-[var(--dim)]"
              />
              <button type="button" aria-label="关闭搜索" onClick={() => setSearchOpen(false)} className={chipBtn(false)}>
                关闭
              </button>
            </div>
            <ul className="mt-2 max-h-64 overflow-y-auto">
              {searchResults.map((g) => (
                <li key={g.name}>
                  <button
                    type="button"
                    aria-label={`定位雪道 ${g.name}`}
                    onClick={() => pickSearchResult(g.name, g.indices)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm hover:bg-black/[0.05]"
                  >
                    <span>{g.name}</span>
                    <span className="tabular-nums text-[var(--dim)]">{fmtLen(g.len)}</span>
                  </button>
                </li>
              ))}
              {searchResults.length === 0 && <li className="px-2.5 py-2 text-sm text-[var(--dim)]">没有匹配的雪道</li>}
            </ul>
          </div>
        </div>
      )}

      {/* Bottom stack: detail, legend/filter, presets */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-stretch gap-2 p-3 pb-safe">
        {runDetail && (
          <div className={`pointer-events-auto mx-auto w-full max-w-xl p-4 ${cardCls}`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold leading-tight">{runDetail.name}</h2>
                <p className="mt-0.5 text-xs text-[var(--dim)]">
                  <span
                    className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]"
                    style={{ background: DIFF_COLOR[runDetail.diff] }}
                  />
                  {DIFF_LABEL[runDetail.diff]}
                  {runDetail.segCount > 1 ? ` · ${runDetail.segCount} 段合并` : ""}
                  {` · ${runDetail.aspect}坡向`}
                </p>
              </div>
              {runDetail.score != null && (
                <div className="text-right">
                  <div className="text-2xl font-bold tabular-nums leading-none">{runDetail.score}</div>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-[var(--dim)]">
                    {runDetail.scoreInfo && (
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ background: SNOW_CLASS_COLOR[runDetail.scoreInfo.snowClass] }}
                      />
                    )}
                    雪况推断 {runDetail.scoreInfo ? SNOW_CLASS_LABEL[runDetail.scoreInfo.snowClass] : ""}
                    {runDetail.scoreInfo?.label ? ` · ${runDetail.scoreInfo.label}` : ""}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-2.5 grid grid-cols-4 gap-2 text-center tabular-nums">
              {[
                ["长度", fmtLen(runDetail.totalLen)],
                ["落差", `${runDetail.top - runDetail.bot} m`],
                ["海拔", `${runDetail.bot}–${runDetail.top}m`],
                ["平均/最大坡度", `${runDetail.pitch}°/${runDetail.maxPitch}°`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-black/[0.045] px-1 py-1.5">
                  <div className="text-sm font-semibold">{value}</div>
                  <div className="text-[11px] text-[var(--dim)]">{label}</div>
                </div>
              ))}
            </div>
            {runDetail.scoreInfo && (
              <ul className="mt-2 space-y-0.5 text-xs leading-relaxed text-[var(--dim)]">
                {runDetail.scoreInfo.factors.map((f) => (
                  <li key={f}>· {f}</li>
                ))}
              </ul>
            )}
            <button
              type="button"
              aria-label="关闭雪道详情"
              onClick={() => setSelection(null)}
              className="mt-2.5 rounded-full border border-[var(--border)] px-3 py-1 text-xs"
            >
              关闭
            </button>
          </div>
        )}

        {liftDetail && (
          <div className={`pointer-events-auto mx-auto w-full max-w-xl p-4 ${cardCls}`}>
            <h2 className="text-lg font-semibold leading-tight">{liftDetail.name}</h2>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{LIFT_LABEL[liftDetail.type] ?? liftDetail.type}</p>
            {(() => {
              const entry =
                selection?.kind === "lift" ? (liftEntries[selection.index] ?? null) : null;
              if (!entry) {
                return (
                  <p className="mt-1.5 text-sm text-[var(--dim)]">
                    {liftStatusLoading && liftBoardFresh
                      ? "正在获取缆车状态，暂按未开放显示…"
                      : showLiftBoard
                        ? "未开放（不在官方 lift board 名单上，如魔毯和 Kadenwood）"
                        : isTomorrow
                          ? "雪场已关闭，缆车未开放（官方状态更新中）"
                          : "缆车状态更新中，暂按未开放显示"}
                  </p>
                );
              }
              return (
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm tabular-nums">
                  <span className="font-medium">{STATUS_LABEL[entry.status]}</span>
                  {entry.inferredOpen ? (
                    <span className="text-[11px] text-[var(--dim)]">
                      （官方名单报暂停，下段已开，按开放显示）
                    </span>
                  ) : null}
                  {entry.waitMin != null && entry.status === "open" ? (
                    <span>
                      {liftDetail.name === "Peak 2 Peak Gondola" ? "等待（不分方向）" : "下站上山等待"}{" "}
                      <strong style={{ color: waitColor(entry.waitMin) }}>{entry.waitMin} 分钟</strong>
                    </span>
                  ) : null}
                  {waitsCheckedAt && (
                    <span className="text-[11px] text-[var(--dim)]">
                      {new Date(waitsCheckedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} 更新
                    </span>
                  )}
                </p>
              );
            })()}
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center tabular-nums">
              {[
                ["长度", fmtLen(liftDetail.len)],
                ["落差", `${liftDetail.top - liftDetail.bot} m`],
                ["海拔", `${liftDetail.bot}–${liftDetail.top}m`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-black/[0.045] px-1 py-1.5">
                  <div className="text-sm font-semibold">{value}</div>
                  <div className="text-[11px] text-[var(--dim)]">{label}</div>
                </div>
              ))}
            </div>
            <button
              type="button"
              aria-label="关闭缆车详情"
              onClick={() => setSelection(null)}
              className="mt-2.5 rounded-full border border-[var(--border)] px-3 py-1 text-xs"
            >
              关闭
            </button>
          </div>
        )}

        {(liftsOn || runsOn) && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 self-start rounded-[22px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs backdrop-blur shadow-[0_4px_20px_rgba(28,28,30,0.08)]">
          {liftsOn && (
            <>
              <span className="font-semibold">缆车</span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-[3.5px] w-6 rounded-full shadow-[0_0_0_1.5px_#fff,0_0_0_2px_rgba(60,60,67,0.25)]"
                  style={{ background: LIFT_LINE_COLOR }}
                />
                开放
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-[3.5px] w-6 rounded-full shadow-[0_0_0_1.5px_#fff,0_0_0_2px_rgba(60,60,67,0.25)]"
                  style={{
                    background: `repeating-linear-gradient(90deg, ${LIFT_HOLD_COLOR} 0 9px, transparent 9px 14px)`,
                  }}
                />
                暂停
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-[3.5px] w-6 rounded-full shadow-[0_0_0_1.5px_#fff,0_0_0_2px_rgba(60,60,67,0.25)]"
                  style={{
                    background: `repeating-linear-gradient(90deg, ${LIFT_LINE_COLOR}99 0 7px, transparent 7px 12px)`,
                  }}
                />
                未开放
              </span>
              <span className="hidden text-[var(--dim)] sm:inline">名字后数字=等待分钟</span>
              {runsOn && <span aria-hidden="true" className="h-4 w-px bg-[var(--border)]" />}
            </>
          )}
          {runsOn &&
            DIFFS.map((d) => (
              <button
                key={d}
                type="button"
                aria-label={`切换${DIFF_LABEL[d]}雪道显示`}
                aria-pressed={diffOn[d]}
                onClick={() => setDiffOn((prev) => ({ ...prev, [d]: !prev[d] }))}
                className={`flex items-center gap-1.5 rounded-full px-2 py-1 text-xs transition-colors ${
                  diffOn[d]
                    ? "bg-black/[0.05] font-medium text-[var(--text)]"
                    : "text-[var(--dim)] line-through opacity-60"
                }`}
              >
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: DIFF_COLOR[d] }} />
                {DIFF_LABEL[d]}
              </button>
            ))}
        </div>
        )}

        {snowOn && (
          <div
            aria-label="雪况热力图例"
            className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 self-start rounded-[22px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs backdrop-blur shadow-[0_4px_20px_rgba(28,28,30,0.08)]"
          >
            <span className="font-semibold">雪况热力</span>
            {SNOW_CLASSES.map((cls) => (
              <span key={cls} className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ background: SNOW_CLASS_COLOR[cls] }}
                />
                {SNOW_CLASS_LABEL[cls]}
              </span>
            ))}
            <span className="text-[var(--dim)]">
              {snowData ? "半透明叠加，模型推断" : snow.isPending ? "正在获取雪况…" : "雪况数据不可用"}
            </span>
          </div>
        )}

        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
          {(
            [
              ["overview", "双山全景"],
              ["whistler", "Whistler"],
              ["blackcomb", "Blackcomb"],
              ["village", "村庄"],
            ] as [Preset, string][]
          ).map(([p, label]) => (
            <button
              key={p}
              type="button"
              aria-label={`视角：${label}`}
              aria-pressed={preset === p}
              onClick={() => goPreset(p)}
              className={chipBtn(preset === p)}
            >
              {p === "overview" && <GondolaIcon />}
              {label}
            </button>
          ))}
          <button type="button" aria-label="搜索雪道" onClick={() => setSearchOpen(true)} className={chipBtn(false)}>
            <SearchIcon />
            搜索雪道
          </button>
          <button type="button" aria-label="数据说明" onClick={() => setAboutOpen(true)} className={chipBtn(false)}>
            <InfoIcon />
            数据说明
          </button>
          <span className="ml-auto hidden text-[11px] text-[#3a3a3c] [text-shadow:0_1px_3px_rgba(255,255,255,.95)] sm:block">
            拖动旋转 · 双指缩放 · 点雪道/缆车看详情 · 放大看全部缆车名
          </span>
        </div>
      </div>

      {aboutOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/45 p-3 pb-safe sm:items-center">
          <div className="max-h-[86dvh] w-full max-w-lg overflow-y-auto rounded-[20px] border border-[var(--border)] bg-white p-5 shadow-[0_8px_32px_rgba(28,28,30,0.16)]">
            <h2 className="text-lg font-semibold">这张地图有多准</h2>
            <div className="mt-2 space-y-2.5 text-sm leading-relaxed text-[var(--dim)]">
              <p>
                <strong className="text-[var(--text)]">地形</strong>：AWS Terrain Tiles 高程数据（约 10m 原始网格，模型网格约
                39m），山脊、碗状地形、冰川位置是真实的；垂直方向放大了 1.3 倍方便看起伏，坡度统计用真实海拔计算。
                模型边缘做了羽化淡出融入背景，那一圈是视觉处理、不是地形消失，雪道缆车在边缘也随之淡出。
              </p>
              <p>
                <strong className="text-[var(--text)]">雪道与缆车</strong>：OpenStreetMap 测绘数据（{OSM_DATE.slice(0, 10)} 快照），
                共 {RUNS.length} 条 downhill 雪道段、{LIFTS.length} 条缆车线、410 根缆车塔柱。走向、名称、难度分级基本齐全；
                但 OSM 画的是雪道中心线，图上宽度按难度示意，不是实测宽度，转角做了圆滑处理（偏离原走向至多几米）。
                野雪碗和树林区是面状区域，中心线只能大致表达。
                官方口径约 241 条道，OSM 把同一条道切成多段，所以段数更多。
              </p>
              <p>
                <strong className="text-[var(--text)]">雪况热力</strong>：默认关，打开后是铺在地形上的半透明叠加层，
                雪道难度色和红色缆车线都压在它上面、不会被盖住。每个地形点按海拔、坡向、坡度逐点分类，分四类：
                <em>粉雪</em>（近 72 小时新雪 ≥12cm 或近 24 小时 ≥8cm、海拔高于冻结线 450m 以上、气温低于 -2°C、非正向阳坡）、
                <em>冰</em>（海拔在冻结线 +180m 以下且气温高于 -1.5°C 或近 24 小时下过雨——融化再冻；或近 72 小时新雪不足 6cm 的陡峭向阳坡）、
                <em>普通</em>（有存雪但够不上粉雪，压雪/普通雪面）、
                <em>没雪</em>（低山模型雪深不足 18cm，或远低于冻结线且暖雨露地）。
                依据是 Open-Meteo 气象模型的冻结线、新雪量、降雨和分海拔气温/雪深，合成坡向（北坡存雪、南坡日照融化）
                的<em>模型推断</em>，不是雪面实测：它不知道哪条道此刻被滑烂了、蘑菇包多高、巡逻队临时关了哪段——
                那一层只有滑过的人知道。官方压雪名单还没接入，是下一版的事。雪道和缆车是基础图层（默认都开），
                关掉最后一个时会自动恢复另一个，不会出现只剩空白地形；雪况热力开着时才允许两个基础层都关。
              </p>
              <p>
                <strong className="text-[var(--text)]">天气系统</strong>：天空、雾、光照和飘雪由高山带（2180m）的
                Open-Meteo 实时天气驱动，分五档：<em>晴天</em>（天蓝天空+阳光）、<em>多云</em>（淡蓝+云层）、
                <em>阴天</em>（灰白+雾更重）、<em>雪天</em>（灰白天空+飘雪）、<em>大雪</em>（雪花更密更大、雾更浓）。
                判定用 weather_code、当前降雪率和云量：下雪码或降雪 ≥0.1cm/h 为雪天，其中大雪码或 ≥1cm/h 为大雪；
                云量 ≥80% 或阴/雾/雨码为阴天（雨和雾没有单独档位，按阴天画），云量 ≥30% 为多云，其余晴天。
                雪花飘移方向跟高山风向走。雪道和缆车线不受雾影响，大雪时也保持可读；天气随雪况一起刷新。
                天气颜色只在地平线以上（天空），山体模型下方始终是同样的白色/灰色，不随天气变蓝。雪况展开面板里的未来24小时降雪柱状图是高山带逐小时预报（纵轴 cm/h，时间是 BC 时间），wttr.in / 7Timer 备用源只有 3 小时量、均分到每小时。
              </p>
              <p>
                <strong className="text-[var(--text)]">今日/明日推荐评分</strong>：合并在雪况面板里，不另占顶部位置。
                按 BC 时间切换（BC 永久夏令时 UTC-7，不用手机本地时间）：BC 15:30 雪场关闭后到午夜是<em>明日推荐</em>，
                用明天预报评分——新雪是今晚到明天下午的预报累计，冻结线、气温、风是明天白天（8:00–15:00）的值；
                明天缆车状态未公布，缆车可达性和排队两项两边都按中性分，胜负由预报雪质、风和地形决定，也不给 Peak 2 Peak 路线。
                BC 次日凌晨起恢复<em>今日推荐</em>：清晨缆车未开时（BC 9:00 前且开放未过半）先按今日预报评分，缆车可达性和排队两项按中性分，清晨全关不会把分数拉低；缆车开放过半或 BC 9:00 后切换实时缆车评分，9:00 后仍全关就按真实关闭打分。
                Whistler 与 Blackcomb 各满分 10 分（一位小数），五项加权：<em>缆车可达性 35%</em>（关键缆车按重要性加权的开放比例，
                高山缆车权重最高，暂停/待开放只算部分；Peak 2 Peak 是两山连接线，不计入任何一边）、
                <em>排队 20%</em>（上山 gondola 与关键缆车已公布等待的加权平均；没公布等待不估算，那边排队项按中性分处理并在理由里注明）、
                <em>雪质 25%</em>（该山雪道雪况推断分按长度加权，雪道按距两峰远近分山；<em>特别冰时 Whistler 在这一项加成</em>——
                冰的程度按冰类雪道占比、冻结线高低和融冻信号（近 24 小时降雨、气温跨 0°C 且新雪少）合成，
                越冰加成越大，满额约值总分 0.7 分，因为冰天 Whistler 压雪道和地形更友好；加成只在真冰时出现，粉雪天为零，
                也压不过缆车大面积关闭）、
                <em>风和能见度 10%</em>（高山风速/阵风与天气档位，两山共用同一片天，有高山缆车暂停的那边额外扣分）、
                <em>地形 10%</em>（两座山雪道总长度对比，各难度等权，不分水平）。
                分高的一座标蓝色并写明「今日选择」或「明日选择」，另一座黑色；只有完全同分才写「两边接近」。
                <em>路线</em>（只在今日实时推荐，缆车开放后）：今日选择是 Whistler、但 Whistler Village Gondola 已公布排队比 Excalibur 多 15 分钟以上时，
                分数下面会给一行路线——先坐 Excalibur 上 Blackcomb，再 Peak 2 Peak 过去；Peak 2 Peak 未开放、
                Excalibur 未全开或任一等待未公布时不给这条路线（等待不估算）。路线只改上山方式，不改分数。
                今日实时推荐在缆车状态加载中或过期时不给分（和缆车线暂按未开放同一原则），确认后才出现；
                清晨开门前的今日预报推荐和明日推荐不依赖缆车板，照常给分。
                收起雪况面板时第二行末尾带「今日/明日选择」和胜者分数，展开看两座山分数和三条理由。
              </p>
              <p>
                <strong className="text-[var(--text)]">缆车等待与状态</strong>：官方 lift board
                上的全部缆车都标了，状态看缆车线本身：按滑雪地图惯例画粗线带白色描边，
                实线红=开放、虚线橙=暂停（on hold，可能恢复）、虚线淡红=关闭/待开放。
                缆车名字横排标在自己的线上；等待分钟数跟在名字后（如「· 3 min」），
                没公布就不写；暂停/关闭的在名字后写明「· 暂停」「· 关闭」。
                排队面板收起时只看 Whistler / Excalibur / Creekside 三条，展开时列出全部公布等待分钟的缆车
                （5 个一排、按等待从长到短），没公布分钟的不列进来。
                Peak 2 Peak 只有一个等待值、不分方向；下山（download）排队这里不估算。
                魔毯和私人的 Kadenwood Gondola 不在官方名单上，按未开放画虚线淡红、名字后不写等待；官方名单上的 Bubly Tube Park 和已拆除的 Horstman
                T-Bar 在 OSM 里没有线路，地图上没有对应标记。Showcase Quad 对应官方名单里的旧名
                Showcase T-Bar。数据经 status.live 转发布官方名单，页面打开和刷新时经 Cloudflare 代理实时获取（见下），开着页面每 5 分钟自动刷新，也可手动刷新。
                状态以官方 lift board 为准，唯一例外是三条村庄分段 gondola
                （Excalibur / Whistler Village / Blackcomb 的 Lower 与 Upper）：
                官方名单的 Upper 段经常滞后（如 2026-12-27 整天、12-28 上午
                Excalibur Gondola Upper 名单写暂停，Epic 和现场都是开放），
                分段 gondola 本来就是一条线一起运行，所以 Lower 段开放时
                Upper 段按开放显示（实线，点开详情会注明），Lower 没开时
                Upper 跟官方名单；高山椅子不做这种推断，暂停就是暂停。
                实际仍以现场为准。
                这个页面托管在 GitHub Pages（静态页面，没有服务器）：天气由浏览器打开页面时
                直接连 Open-Meteo 拿实时数据，开着页面时定时再刷，没人打开就不用刷；
                缆车名单不允许浏览器直连 status.live，改经一个 Cloudflare 代理转发：
                页面打开、手动刷新和每 5 分钟自动刷新时都向代理要最新名单，
                代理在边缘缓存 4 分钟，所以缆车状态最多延迟约 4 分钟。
                代理连不上时回退读随页面发布的静态数据文件（GitHub Actions 每 15 分钟更新）；
                两边都拿不到、或数据超过 35 分钟没更新时，缆车暂按未开放显示并注明，自动重试中；
                刷新失败时面板会写明失败原因。BC 15:30 后雪场关闭，缆车面板会直接写明
                缆车未开放，不会整块消失。
              </p>
              <p className="text-xs">
                数据来源：© OpenStreetMap contributors（ODbL）· AWS Terrain Tiles / Mapzen · Open-Meteo · status.live 转发布官方缆车名单。
                出发前请以 Whistler Blackcomb 官方雪报和巡逻队标识为准。
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭数据说明"
              onClick={() => setAboutOpen(false)}
              className="mt-4 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)]"
            >
              知道了
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
