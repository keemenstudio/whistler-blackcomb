#!/usr/bin/env node
// Fetch Whistler Blackcomb's lift board and write it as a static JSON
// data file for the GitHub Pages site.
//
// The official whistlerblackcomb.com lift-status page is a JS shell with
// no data in its HTML; status.live republishes the resort's own lift
// board server-side (checked every ~5 min), including wait minutes when
// the board publishes them. status.live sends no CORS header, so the
// browser cannot fetch it directly — this script runs in GitHub Actions
// every 15 minutes instead (see .github/workflows/lift-status.yml).
//
// Output: public/data/lift-status.json
//   { asOf, checkedAt, lifts: [{ name, status, waitMin }] }
// waitMin is 0 for an explicit "no wait" and null when the board
// publishes no wait for that lift (never estimated).
//
// Exits non-zero without touching the existing file when the fetch or
// parse fails, so a bad run never replaces good data with an empty board.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BOARD_URL = "https://status.live/ski/whistler-blackcomb";
const OUT_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "public",
  "data",
  "lift-status.json",
);

const HEADERS = {
  "User-Agent":
    "WhistlerBlackcombSkiMap/1.0 (+https://github.com/keemenstudio/whistler-blackcomb)",
  Accept: "text/html,application/xhtml+xml",
};

function toStatus(raw) {
  return raw === "open" || raw === "hold" || raw === "closed" || raw === "scheduled"
    ? raw
    : "unknown";
}

function parseLiftBoard(html) {
  // Wait spans come in three shapes: "N min", "no wait" (class
  // "wait zero", an explicit 0), and long waits (class "wait long");
  // lifts the board publishes no wait for have no wait span at all.
  const byName = new Map();
  // The tempered dot keeps a match inside its own <li>: a lift whose
  // markup ever differs must be skipped, never inherit the previous
  // lift's status by matching across the item boundary.
  const liftRe =
    /<li class="lift (\w+)">(?:(?!<\/li>)[\s\S])*?<span class="name">([^<]+)<\/span>(?:<span class="wait[^"]*">(?:(\d+) min|(no wait))<\/span>)?/g;
  for (const m of html.matchAll(liftRe)) {
    const name = (m[2] ?? "").trim();
    if (!name || byName.has(name)) continue;
    byName.set(name, {
      name,
      status: toStatus(m[1]),
      waitMin: m[3] != null ? Number(m[3]) : m[4] != null ? 0 : null,
    });
  }
  const lifts = [...byName.values()];
  if (lifts.length < 10) {
    throw new Error(`lift board parse found only ${lifts.length} lifts`);
  }
  const checkedAt = html.match(/Checked <span class="ago" data-t="([^"]+)"/)?.[1] ?? null;
  return { checkedAt, lifts };
}

async function fetchBoard() {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(BOARD_URL, {
        headers: HEADERS,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`status.live HTTP ${res.status}`);
      return parseLiftBoard(await res.text());
    } catch (err) {
      lastError = err;
      console.error(`attempt ${attempt} failed: ${err.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  throw lastError;
}

const board = await fetchBoard();
const payload = {
  asOf: new Date().toISOString(),
  checkedAt: board.checkedAt,
  lifts: board.lifts,
};
await mkdir(dirname(OUT_PATH), { recursive: true });
await writeFile(OUT_PATH, JSON.stringify(payload, null, 2) + "\n");
const open = board.lifts.filter((l) => l.status === "open").length;
const waits = board.lifts.filter((l) => l.waitMin != null).length;
console.log(
  `wrote ${OUT_PATH}: ${board.lifts.length} lifts (${open} open, ${waits} with published waits), checkedAt=${board.checkedAt}`,
);
