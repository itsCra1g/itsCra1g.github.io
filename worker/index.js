// itscra1g.com: tiny server for the live bits of the home page.
//   /api/live   -> is itsCRA1G live on Twitch / Kick, and how many viewers
//   /api/clips  -> latest popular Twitch clips
// Everything else is served straight from the site files.
// Keys live in Cloudflare (Worker > Settings > Variables and Secrets), never in this file:
//   TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, KICK_CLIENT_ID, KICK_CLIENT_SECRET

const CHANNEL = "itscra1g";
const LIVE_TTL = 60;          // seconds: how long a live check is reused
const CLIPS_TTL = 30 * 60;    // seconds: how long the clip list is reused

const tokens = {};            // app tokens, kept while this copy of the Worker is running

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/live") return cached(request, ctx, LIVE_TTL, () => live(env));
    if (url.pathname === "/api/clips") return cached(request, ctx, CLIPS_TTL, () => clips(env));
    if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
    return env.ASSETS.fetch(request);
  }
};

// ---- caching: every visitor shares one answer per minute, so Twitch/Kick are asked rarely
async function cached(request, ctx, ttl, make) {
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + new URL(request.url).pathname, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  let body;
  try { body = await make(); } catch (e) { body = { error: String(e && e.message || e) }; ttl = 30; }
  const res = json(body, 200, ttl);
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

function json(obj, status = 200, ttl = 0) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": ttl ? "public, max-age=" + ttl : "no-store",
      "access-control-allow-origin": "*"
    }
  });
}

// ---- app tokens (client credentials), reused until they expire
async function token(name, url, id, secret) {
  const t = tokens[name];
  if (t && t.exp > Date.now() + 60000) return t.value;
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials" })
  });
  if (!r.ok) throw new Error(name + " token " + r.status);
  const j = await r.json();
  tokens[name] = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

async function twitchGet(env, path) {
  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) throw new Error("Twitch keys not set");
  const tk = await token("twitch", "https://id.twitch.tv/oauth2/token", env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET);
  const r = await fetch("https://api.twitch.tv/helix/" + path, {
    headers: { "Client-Id": env.TWITCH_CLIENT_ID, "Authorization": "Bearer " + tk }
  });
  if (r.status === 401) { delete tokens.twitch; throw new Error("Twitch 401"); }
  if (!r.ok) throw new Error("Twitch " + r.status);
  return r.json();
}

async function kickGet(env, path) {
  if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) throw new Error("Kick keys not set");
  const tk = await token("kick", "https://id.kick.com/oauth/token", env.KICK_CLIENT_ID, env.KICK_CLIENT_SECRET);
  const r = await fetch("https://api.kick.com/public/v1/" + path, {
    headers: { "Authorization": "Bearer " + tk, "Accept": "application/json" }
  });
  if (r.status === 401) { delete tokens.kick; throw new Error("Kick 401"); }
  if (!r.ok) throw new Error("Kick " + r.status);
  return r.json();
}

// ---- /api/live
async function live(env) {
  const out = { checked: new Date().toISOString(), twitch: null, kick: null };
  const [tw, kk] = await Promise.allSettled([
    twitchGet(env, "streams?user_login=" + CHANNEL),
    kickGet(env, "channels?slug=" + CHANNEL)
  ]);
  if (tw.status === "fulfilled") {
    const s = (tw.value.data || [])[0];
    out.twitch = s ? { live: true, viewers: s.viewer_count || 0, title: s.title || "", game: s.game_name || "", started: s.started_at || null }
                   : { live: false };
  } else out.twitchError = String(tw.reason && tw.reason.message || tw.reason);
  if (kk.status === "fulfilled") {
    const c = (kk.value.data || [])[0] || {};
    const s = c.stream || c.livestream || {};
    const on = !!(s.is_live || s.isLive);
    out.kick = on ? { live: true, viewers: s.viewer_count || s.viewers || 0, title: c.stream_title || s.session_title || "", game: (c.category && c.category.name) || "" }
                  : { live: false };
  } else out.kickError = String(kk.reason && kk.reason.message || kk.reason);
  out.live = !!((out.twitch && out.twitch.live) || (out.kick && out.kick.live));
  return out;
}

// ---- /api/clips: most-viewed clips from the last 60 days, or all-time if there are fewer than 3
async function clips(env) {
  const u = await twitchGet(env, "users?login=" + CHANNEL);
  const id = u.data && u.data[0] && u.data[0].id;
  if (!id) return { clips: [] };
  // Twitch only looks one week past started_at unless ended_at is given too.
  const since = new Date(Date.now() - 60 * 864e5).toISOString(), now = new Date().toISOString();
  let c = await twitchGet(env, "clips?broadcaster_id=" + id + "&first=20&started_at=" + encodeURIComponent(since) + "&ended_at=" + encodeURIComponent(now));
  if ((c.data || []).length < 3) c = await twitchGet(env, "clips?broadcaster_id=" + id + "&first=20");   // not many lately: use the all-time favourites
  const list = (c.data || [])
    .sort((a, b) => (b.view_count || 0) - (a.view_count || 0))
    .slice(0, 6)
    .map(x => ({ title: x.title, url: x.url, thumb: x.thumbnail_url, views: x.view_count, duration: x.duration, created: x.created_at, by: x.creator_name }));
  return { clips: list };
}
