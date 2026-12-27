// Cloudflare Worker: live lift-status proxy for the Whistler Blackcomb map.
//
// The browser cannot fetch status.live directly (no CORS header), so the
// page fetches this Worker instead. The Worker fetches the board
// server-side, parses it, and returns JSON with CORS enabled.
// Responses are edge-cached for 4 minutes so visitor refreshes do not
// hammer the source.
//
// Deployed at https://wb-lifts.keemenliu.workers.dev/ (2026-12-27);
// the page fetches it on open/refresh (src/api.ts LIFT_PROXY_URL) and
// falls back to data/lift-status.json if it is unreachable.
// Redeploy: Cloudflare dashboard -> Workers & Pages -> wb-lifts ->
// Edit code, paste this file, Deploy.

const BOARD_URL = "https://status.live/ski/whistler-blackcomb";
const CACHE_SECONDS = 240;

function toStatus(raw) {
  return raw === "open" || raw === "hold" || raw === "closed" || raw === "scheduled"
    ? raw
    : "unknown";
}

function parseLiftBoard(html) {
  const byName = new Map();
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

export default {
  async fetch(request, env, ctx) {
    const cache = caches.default;
    const cacheKey = new Request(new URL(request.url).origin + "/lift-status");
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    let payload;
    try {
      const res = await fetch(BOARD_URL, {
        headers: {
          "User-Agent":
            "WhistlerBlackcombSkiMap/1.0 (+https://github.com/keemenstudio/whistler-blackcomb)",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      if (!res.ok) throw new Error(`status.live HTTP ${res.status}`);
      const board = parseLiftBoard(await res.text());
      payload = {
        asOf: new Date().toISOString(),
        checkedAt: board.checkedAt,
        lifts: board.lifts,
      };
    } catch (err) {
      return new Response(JSON.stringify({ error: String(err) }), {
        status: 502,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const response = new Response(JSON.stringify(payload), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  },
};
