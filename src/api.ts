// Static-hosting data layer (GitHub Pages: no server).
//
// Weather: the browser fetches Open-Meteo directly (it serves
// `access-control-allow-origin: *`), so snow/weather/recommendation are
// live at page open and on the page's own refresh timers — no backend
// refresh needed.
//
// Lift status: status.live sends no CORS header, so the browser cannot
// fetch it directly. Instead the page fetches a Cloudflare Worker proxy
// (cloudflare-worker.js, deployed at LIFT_PROXY_URL) that fetches the
// board server-side and returns it as JSON with CORS enabled, edge-cached
// for 4 minutes. So lift status is live at page open and on refresh,
// with no dependence on a scheduled job. If the Worker is unreachable,
// the page falls back to public/data/lift-status.json (still written by
// the GitHub Actions cron job); if that file is older than LIFT_STALE_MS
// the board is reported stale and the UI falls back to its conservative
// not-open display instead of presenting old waits as current.

import { fetchSnowDirect, type LiftBoardEntry, type SnowData } from "./data";

export interface SnowConditionsResult {
  asOf: string | null;
  stale: boolean;
  error: string | null;
  data: SnowData | null;
}

export interface LiftStatusResult {
  asOf: string | null;
  stale: boolean;
  error: string | null;
  data: { checkedAt: string | null; lifts: LiftBoardEntry[] } | null;
}

const LIFT_STALE_MS = 35 * 60 * 1000;

// Cloudflare Worker proxy (see cloudflare-worker.js). Returns the same
// { asOf, checkedAt, lifts } shape as the static fallback file.
const LIFT_PROXY_URL = "https://wb-lifts.keemenliu.workers.dev/";

interface LiftBoardJson {
  asOf?: string | null;
  checkedAt?: string | null;
  lifts?: LiftBoardEntry[];
}

async function fetchLiftBoardJson(url: string, label: string): Promise<LiftBoardJson> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    // no-store: a manual refresh must not be answered from the browser
    // cache. The Worker's own 4-minute edge cache still protects the
    // source from visitor refreshes.
    const res = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
    const json = (await res.json()) as LiftBoardJson;
    if (!Array.isArray(json.lifts) || json.lifts.length < 10) {
      throw new Error(`${label}返回的数据不完整`);
    }
    return json;
  } catch (err) {
    if (controller.signal.aborted) throw new Error(`${label}请求超时`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function liftBoardResult(json: LiftBoardJson, staleNote: string | null): LiftStatusResult {
  const asOf = json.asOf ?? json.checkedAt ?? null;
  const ageMs = asOf ? Date.now() - Date.parse(asOf) : Infinity;
  // The proxy's asOf is ~now, so allow a few minutes of clock skew
  // (negative age) instead of calling a fresh board stale.
  const stale = !(ageMs > -10 * 60 * 1000 && ageMs < LIFT_STALE_MS);
  const ageNote = `缆车数据已 ${Number.isFinite(ageMs) ? Math.max(0, Math.round(ageMs / 60000)) : "?"} 分钟未更新`;
  return {
    asOf,
    stale,
    error: stale ? (staleNote ? `${staleNote}；${ageNote}` : ageNote) : null,
    data: { checkedAt: json.checkedAt ?? asOf, lifts: json.lifts ?? [] },
  };
}

export const api = {
  async getSnowConditions(_args: { force?: boolean } = {}): Promise<SnowConditionsResult> {
    try {
      const data = await fetchSnowDirect();
      return { asOf: new Date().toISOString(), stale: false, error: null, data };
    } catch (err) {
      return {
        asOf: null,
        stale: false,
        error: err instanceof Error ? err.message : "雪况数据获取失败",
        data: null,
      };
    }
  },

  async getLiftStatus(_args: { force?: boolean } = {}): Promise<LiftStatusResult> {
    // Primary: live board via the Cloudflare Worker proxy.
    let proxyError: string;
    try {
      const json = await fetchLiftBoardJson(LIFT_PROXY_URL, "缆车代理");
      return liftBoardResult(json, null);
    } catch (err) {
      proxyError = err instanceof Error ? err.message : "缆车代理获取失败";
    }
    // Fallback: static file committed by the Actions cron job.
    try {
      // Cache-bust: Pages serves the JSON with a cache lifetime, and a
      // manual refresh must see the newest committed board.
      const url = `${import.meta.env.BASE_URL}data/lift-status.json?t=${Date.now()}`;
      const json = await fetchLiftBoardJson(url, "缆车数据文件");
      return liftBoardResult(json, proxyError);
    } catch (err) {
      const fileError = err instanceof Error ? err.message : "缆车数据文件获取失败";
      return {
        asOf: null,
        stale: false,
        error: `${proxyError}；${fileError}`,
        data: null,
      };
    }
  },
};
