// Static-hosting data layer (GitHub Pages: no server).
//
// Weather: the browser fetches Open-Meteo directly (it serves
// `access-control-allow-origin: *`), so snow/weather/recommendation are
// live at page open and on the page's own refresh timers — no backend
// refresh needed.
//
// Lift status: status.live sends no CORS header, so the browser cannot
// fetch it. A GitHub Actions cron job (.github/workflows/lift-status.yml)
// fetches the board every 15 minutes, writes public/data/lift-status.json,
// commits it, and redeploys Pages in the same run. The page just reads
// that JSON file. Waits are therefore at most ~15 minutes old (plus
// occasional Actions scheduling delay); if the file is older than
// LIFT_STALE_MS the board is reported stale and the UI falls back to
// its conservative not-open display instead of presenting old waits
// as current.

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
    try {
      // Cache-bust: Pages serves the JSON with a cache lifetime, and a
      // manual refresh must see the newest committed board.
      const url = `${import.meta.env.BASE_URL}data/lift-status.json?t=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`缆车数据文件 HTTP ${res.status}`);
      const json = (await res.json()) as {
        asOf?: string | null;
        checkedAt?: string | null;
        lifts?: LiftBoardEntry[];
      };
      if (!Array.isArray(json.lifts) || json.lifts.length < 10) {
        throw new Error("缆车数据文件不完整");
      }
      const asOf = json.asOf ?? json.checkedAt ?? null;
      const ageMs = asOf ? Date.now() - Date.parse(asOf) : Infinity;
      const stale = !(ageMs >= 0 && ageMs < LIFT_STALE_MS);
      return {
        asOf,
        stale,
        error: stale
          ? `缆车数据已 ${Number.isFinite(ageMs) ? Math.max(0, Math.round(ageMs / 60000)) : "?"} 分钟未更新`
          : null,
        data: { checkedAt: json.checkedAt ?? asOf, lifts: json.lifts },
      };
    } catch (err) {
      return {
        asOf: null,
        stale: false,
        error: err instanceof Error ? err.message : "缆车等待数据获取失败",
        data: null,
      };
    }
  },
};
