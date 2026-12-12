// itscra1g.com: tiny server for the live bits of the home page.
//   /api/live   -> is itsCRA1G live on Twitch / Kick, and how many viewers
//   /api/clips  -> latest popular Twitch clips
//   /api/stats  -> follower and member counts for the Work with me page
//   /api/contact -> the contact form on /contact/, sent to Craig by email (Cloudflare Email Routing)
//   /api/chat/*  -> Combined Chat mod view: private rooms for each streamer's mods (worker/room.js)
// Everything else is served straight from the site files.
// Keys live in Cloudflare (Worker > Settings > Variables and Secrets), never in this file:
//   TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, KICK_CLIENT_ID, KICK_CLIENT_SECRET
//   YOUTUBE_API_KEY  (optional: YouTube subscriber count on /work-with-me/)
//   CONTACT_TO  (the inbox contact-form messages go to; must be a verified Email Routing destination)

import { chatApi, ChatRoom } from "./room.js";
export { ChatRoom };

const CHANNEL = "itscra1g";
const LIVE_TTL = 60;          // seconds: how long a live check is reused
const CLIPS_TTL = 30 * 60;    // seconds: how long the clip list is reused
const STATS_TTL = 60 * 60;    // seconds: how long follower counts are reused
const DISCORD_INVITE = "MpxH5wesAD";
const YOUTUBE_HANDLE = "@ItsCra1g";

const tokens = {};            // app tokens, kept while this copy of the Worker is running

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/live") return cached(request, ctx, LIVE_TTL, () => live(env));
    if (url.pathname === "/api/clips") return cached(request, ctx, CLIPS_TTL, () => clips(env));
    if (url.pathname === "/api/stats") return cached(request, ctx, STATS_TTL, () => stats(env));
    if (url.pathname === "/api/contact") return contact(request, env);
    if (url.pathname.startsWith("/api/chat/")) return chatApi(request, env, url);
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

// ---- /api/stats: each count is left out if its platform doesn't answer
async function stats(env) {
  const out = { checked: new Date().toISOString() };
  const [tw, kk, dc, yt] = await Promise.allSettled([
    (async () => {
      const u = await twitchGet(env, "users?login=" + CHANNEL);
      const id = u.data && u.data[0] && u.data[0].id;
      if (!id) return null;
      const f = await twitchGet(env, "channels/followers?broadcaster_id=" + id + "&first=1");
      return typeof f.total === "number" ? f.total : null;
    })(),
    (async () => {
      // Kick's official API doesn't include followers, so first try the official one (in case it ever does),
      // then Kick's own website data. That second one is unofficial and may be blocked or change without warning.
      try {
        const c = ((await kickGet(env, "channels?slug=" + CHANNEL)).data || [])[0] || {};
        const n = c.followers_count ?? c.followersCount;
        if (typeof n === "number") return n;
      } catch (e) {}
      const r = await fetch("https://kick.com/api/v2/channels/" + CHANNEL, {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
          "Accept-Language": "en-GB,en;q=0.9"
        }
      });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      const n = j && (j.followers_count ?? j.followersCount);
      return typeof n === "number" ? n : null;
    })(),
    (async () => {
      // Discord turns away requests with no User-Agent, which is what a Worker sends by default.
      const r = await fetch("https://discord.com/api/v10/invites/" + DISCORD_INVITE + "?with_counts=true", {
        headers: { "User-Agent": "DiscordBot (https://itscra1g.com, 1.0)", "Accept": "application/json" }
      });
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j.approximate_member_count === "number" ? j.approximate_member_count : null;
    })(),
    (async () => {
      if (!env.YOUTUBE_API_KEY) return null;
      const r = await fetch("https://www.googleapis.com/youtube/v3/channels?part=statistics&forHandle=" + encodeURIComponent(YOUTUBE_HANDLE) + "&key=" + encodeURIComponent(env.YOUTUBE_API_KEY));
      if (!r.ok) return null;
      const st = (((await r.json()).items || [])[0] || {}).statistics || {};
      if (st.hiddenSubscriberCount) return null;
      const n = parseInt(st.subscriberCount, 10);
      return isNaN(n) ? null : n;
    })()
  ]);
  if (tw.status === "fulfilled" && tw.value != null) out.twitchFollowers = tw.value;
  if (kk.status === "fulfilled" && kk.value != null) out.kickFollowers = kk.value;
  if (dc.status === "fulfilled" && dc.value != null) out.discordMembers = dc.value;
  if (yt.status === "fulfilled" && yt.value != null) out.youtubeSubs = yt.value;
  return out;
}

// ---- /api/contact
const FROM = "website@itscra1g.com";
function clean(s, max) { return String(s == null ? "" : s).replace(/[\r\n]+/g, " ").trim().slice(0, max); }
function b64(s) { return btoa(String.fromCharCode(...new TextEncoder().encode(s))); }

async function contact(request, env) {
  if (request.method !== "POST") return json({ error: "Use the form on itscra1g.com/contact/." }, 405);
  let d;
  try { d = await request.json(); } catch (e) { return json({ error: "That didn't send. Please try again." }, 400); }
  // bots: the hidden box is filled, or the form was sent faster than a person could type
  if (d.website || (+d.t || 0) < 3000) return json({ ok: true });
  const name = clean(d.name, 80), email = clean(d.email, 120), topic = clean(d.topic, 40) || "Contact";
  const message = String(d.message || "").replace(/\r/g, "").trim().slice(0, 4000);
  if (!name || !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(email) || message.length < 10)
    return json({ error: "Please fill in your name, a valid email and a message." }, 400);
  if (!env.MAILER || !env.CONTACT_TO) return json({ error: "The form isn't switched on yet. Please email business@itscra1g.com." }, 503);

  // at most 3 messages an hour from one connection
  const ip = request.headers.get("cf-connecting-ip") || "x";
  const key = new Request("https://itscra1g.com/__rate/contact/" + encodeURIComponent(ip));
  const hit = await caches.default.match(key);
  const count = hit ? +(await hit.text()) || 0 : 0;
  if (count >= 3) return json({ error: "Thanks, I've got your messages. Please wait a while before sending another." }, 429);
  await caches.default.put(key, new Response(String(count + 1), { headers: { "cache-control": "max-age=3600" } }));

  const subject = "[itscra1g.com] " + topic + " from " + name;
  const body = "From: " + name + " <" + email + ">\nAbout: " + topic + "\n\n" + message + "\n\n--\nSent from the contact form on itscra1g.com. Reply to this email to answer " + name + ".";
  const raw = [
    "From: itscra1g.com <" + FROM + ">",
    "To: <" + env.CONTACT_TO + ">",
    "Reply-To: =?UTF-8?B?" + b64(name) + "?= <" + email + ">",
    "Subject: =?UTF-8?B?" + b64(subject) + "?=",
    "Date: " + new Date().toUTCString(),
    "Message-ID: <" + crypto.randomUUID() + "@itscra1g.com>",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(body.replace(/\n/g, "\r\n")).replace(/.{76}/g, "$&\r\n")
  ].join("\r\n");
  try {
    const { EmailMessage } = await import("cloudflare:email");
    await env.MAILER.send(new EmailMessage(FROM, env.CONTACT_TO, raw));
  } catch (e) {
    return json({ error: "That didn't send. Please email business@itscra1g.com instead." }, 502);
  }
  return json({ ok: true });
}
