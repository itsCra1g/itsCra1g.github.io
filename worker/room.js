// Combined Chat mod view: one private "room" per streamer, run as a Cloudflare Durable Object.
//
// The streamer's dock in OBS (the "host") is the only thing that talks to Streamer.bot. It sends each chat
// message and event up to its room, and the room passes them on to that streamer's mods.
// Mods open their own link, sign in with Twitch and/or Kick, and the room checks the account matches the
// username the streamer added. Mod actions (ban, timeout, delete, send, pin) are made with the MOD'S OWN
// sign-in, so Twitch and Kick show them as the mod and refuse anyone who isn't a mod there.
//
// Nothing from chat is saved: the last few messages live in memory for mods who join late, and go when the
// room goes idle. Saved per room: the streamer's host key (hashed), channel names, and the mod list.

const HIST_MAX = 60;           // messages kept for mods who join late
const BAN_LIMIT = 5;           // bans + timeouts per mod per minute
const MAX_MODS = 25;
const MAX_IN = 65536;          // biggest message accepted from anyone

const TW_SCOPES = "moderator:manage:banned_users moderator:manage:chat_messages user:write:chat";
const KK_SCOPES = "user:read chat:write moderation:ban moderation:chat_message:manage";

// API hosts; overridable only for local tests
function hosts(env) {
  return {
    twId: env.TEST_TWITCH_ID || "https://id.twitch.tv",
    twApi: env.TEST_TWITCH_API || "https://api.twitch.tv",
    kkId: env.TEST_KICK_ID || "https://id.kick.com",
    kkApi: env.TEST_KICK_API || "https://api.kick.com"
  };
}

function j(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
async function sha(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const low = s => String(s || "").trim().replace(/^@/, "").toLowerCase();
const okName = s => /^[a-z0-9_.-]{1,40}$/.test(s);

// ---------- routes the main Worker hands over: /api/chat/... ----------
export async function chatApi(request, env, url) {
  const p = url.pathname;
  if (p === "/api/chat/config") {
    return j({ twitch: env.TWITCH_CLIENT_ID || "", kick: env.KICK_CLIENT_ID || "", twScopes: TW_SCOPES, kkScopes: KK_SCOPES, kkAuth: hosts(env).kkId + "/oauth/authorize", twAuth: hosts(env).twId + "/oauth2/authorize" });
  }
  if (p === "/api/chat/kick-token" && request.method === "POST") return kickToken(request, env, url);
  const m = p.match(/^\/api\/chat\/room\/([A-Za-z0-9]{16,40})$/);
  if (m) {
    if (request.headers.get("Upgrade") !== "websocket") return j({ error: "websocket only" }, 426);
    if (!env.ROOMS) return j({ error: "mod view not set up" }, 503);
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
  }
  return j({ error: "not found" }, 404);
}

// Kick sign-in: swap the one-time code (or a refresh token) for an access token. Needs the client secret,
// so it happens here. Nothing is stored.
async function kickToken(request, env, url) {
  if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) return j({ error: "Kick isn't set up on this site." }, 503);
  let d;
  try { d = await request.json(); } catch (e) { return j({ error: "bad request" }, 400); }
  const body = new URLSearchParams({ client_id: env.KICK_CLIENT_ID, client_secret: env.KICK_CLIENT_SECRET });
  if (d.refresh_token) { body.set("grant_type", "refresh_token"); body.set("refresh_token", String(d.refresh_token)); }
  else if (d.code && d.verifier) {
    body.set("grant_type", "authorization_code"); body.set("code", String(d.code)); body.set("code_verifier", String(d.verifier));
    body.set("redirect_uri", url.origin + "/chat/");
  } else return j({ error: "bad request" }, 400);
  const r = await fetch(hosts(env).kkId + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) return j({ error: "Kick sign-in didn't work. Try again." }, 400);
  return j({ access_token: t.access_token, refresh_token: t.refresh_token || "", expires_in: t.expires_in || 3600 });
}

// app tokens for looking up channel ids
const apps = {};
async function appToken(env, which) {
  const a = apps[which];
  if (a && a.exp > Date.now() + 60000) return a.v;
  const h = hosts(env);
  const url = which === "twitch" ? h.twId + "/oauth2/token" : h.kkId + "/oauth/token";
  const id = which === "twitch" ? env.TWITCH_CLIENT_ID : env.KICK_CLIENT_ID, sec = which === "twitch" ? env.TWITCH_CLIENT_SECRET : env.KICK_CLIENT_SECRET;
  if (!id || !sec) throw new Error(which + " keys not set");
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: id, client_secret: sec, grant_type: "client_credentials" }) });
  if (!r.ok) throw new Error(which + " token " + r.status);
  const t = await r.json();
  apps[which] = { v: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
  return t.access_token;
}
async function twitchUserId(env, login) {
  const r = await fetch(hosts(env).twApi + "/helix/users?login=" + encodeURIComponent(login), { headers: { "Client-Id": env.TWITCH_CLIENT_ID, "Authorization": "Bearer " + await appToken(env, "twitch") } });
  if (!r.ok) return "";
  const u = ((await r.json()).data || [])[0];
  return u ? String(u.id) : "";
}
async function kickUserId(env, slug) {
  const r = await fetch(hosts(env).kkApi + "/public/v1/channels?slug=" + encodeURIComponent(slug), { headers: { "Accept": "application/json", "Authorization": "Bearer " + await appToken(env, "kick") } });
  if (!r.ok) return "";
  const c = ((await r.json()).data || [])[0];
  return c && c.broadcaster_user_id != null ? String(c.broadcaster_user_id) : "";
}

// ---------- the room ----------
export class ChatRoom {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.hist = []; this.stats = null; this.pin = null; this.qs = []; this.rq = []; this.onst = null;
    this.ctx.blockConcurrencyWhile(async () => {
      this.host = (await ctx.storage.get("host")) || null;
      this.cfg = (await ctx.storage.get("cfg")) || null;
      this.pin = (await ctx.storage.get("pin")) || null;
    });
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: "", at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  socks(role) { return this.ctx.getWebSockets().filter(w => { const a = w.deserializeAttachment() || {}; return a.role === role; }); }
  send(ws, o) { try { ws.send(typeof o === "string" ? o : JSON.stringify(o)); } catch (e) {} }
  toMods(o) { const s = JSON.stringify(o); this.socks("mod").forEach(w => this.send(w, s)); }
  toHost(o) { const s = JSON.stringify(o); this.socks("host").forEach(w => this.send(w, s)); }
  toAll(o) { this.toMods(o); this.toHost(o); }
  online() { return this.socks("mod").map(w => w.deserializeAttachment().mid); }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_IN) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const a = ws.deserializeAttachment() || {};
    if (!a.role) {
      if (m.t !== "hello") return ws.close(4000, "hello first");
      if (Date.now() - a.at > 60000) return ws.close(4000, "too slow");
      return m.role === "host" ? this.helloHost(ws, m) : this.helloMod(ws, m);
    }
    if (a.role === "host") return this.fromHost(ws, a, m);
    if (a.role === "mod") return this.fromMod(ws, a, m);
  }

  async webSocketClose(ws) {
    const a = ws.deserializeAttachment() || {};
    if (a.role === "host" && this.socks("host").filter(w => w !== ws).length === 0) this.toMods({ t: "host", on: false });
    if (a.role === "mod") this.toHost({ t: "who", on: this.socks("mod").filter(w => w !== ws).map(w => w.deserializeAttachment().mid) });
  }
  async webSocketError(ws) { try { ws.close(); } catch (e) {} }

  // ----- host -----
  async helloHost(ws, m) {
    const k = String(m.k || "");
    if (k.length < 24) return ws.close(4001, "bad key");
    const h = await sha(k);
    if (!this.host) { this.host = h; await this.ctx.storage.put("host", h); }
    else if (this.host !== h) { this.send(ws, { t: "err", code: "host" }); return ws.close(4001, "wrong key"); }
    ws.serializeAttachment({ role: "host" });
    if (this.pin && this.pin.until && this.pin.until < Date.now()) this.pin = null;
    this.send(ws, { t: "ok", cfg: this.cfg, who: this.online(), pin: this.pin });
    this.toMods({ t: "host", on: true });
  }

  async fromHost(ws, a, m) {
    if (m.t === "ev" && m.m && m.m.event) {
      const ty = String(m.m.event.type || "");
      if (!/ViewerCountUpdate|StatisticsUpdated/.test(ty)) { this.hist.push(m.m); if (this.hist.length > HIST_MAX) this.hist.shift(); }
      if (/StreamOffline|BroadcastEnded/.test(ty) && this.pin) { this.pin = null; this.ctx.storage.delete("pin"); }
      this.toMods({ t: "ev", m: m.m });
      return;
    }
    if (m.t === "st") { this.stats = m.s || null; this.toMods({ t: "st", s: this.stats }); return; }
    // the questions and redeems lists, and what's on stream: the dock's copy is the one everyone sees
    if (m.t === "qs" && Array.isArray(m.list)) { this.qs = m.list.slice(-60); this.toMods({ t: "qs", list: this.qs }); return; }
    if (m.t === "rq" && Array.isArray(m.list)) { this.rq = m.list.slice(-80); this.toMods({ t: "rq", list: this.rq }); return; }
    if (m.t === "onst") { this.onst = m.x && typeof m.x === "object" ? m.x : null; this.toMods({ t: "onst", x: this.onst }); return; }
    if (m.t === "cfg") return this.setCfg(m.cfg || {});
    if (m.t === "unpin") return this.unpin(null);
    if (m.t === "hpin" && m.pin && typeof m.pin === "object") {
      // the streamer pinned from their own dock: share it with the mods
      const p = m.pin;
      this.pin = { x: p.x || null, by: String(p.by || "the streamer").slice(0, 40), p: p.p === "kick" ? "kick" : "twitch", msgId: String(p.msgId || "").slice(0, 80), until: +p.until || 0, tw: "" };
      await this.ctx.storage.put("pin", this.pin);
      this.toMods({ t: "pin", pin: this.pin });
      return;
    }
  }

  async setCfg(c) {
    const old = this.cfg || {};
    const mods = (Array.isArray(c.mods) ? c.mods : []).slice(0, MAX_MODS).map(x => ({
      id: String(x.id || "").slice(0, 24), s: String(x.s || "").slice(0, 64),
      tw: low(x.tw).slice(0, 40), kk: low(x.kk).slice(0, 40), ban: !!x.ban, feat: !!x.feat
    })).filter(x => /^[A-Za-z0-9]{6,24}$/.test(x.id) && x.s.length >= 16 && ((x.tw && okName(x.tw)) || (x.kk && okName(x.kk))));
    const cfg = { tw: low(c.tw).slice(0, 40), kk: low(c.kk).slice(0, 40), twId: "", kkId: "", mods };
    if (cfg.tw && !okName(cfg.tw)) cfg.tw = "";
    if (cfg.kk && !okName(cfg.kk)) cfg.kk = "";
    try { cfg.twId = cfg.tw ? (cfg.tw === old.tw && old.twId ? old.twId : await twitchUserId(this.env, cfg.tw)) : ""; } catch (e) {}
    try { cfg.kkId = cfg.kk ? (cfg.kk === old.kk && old.kkId ? old.kkId : await kickUserId(this.env, cfg.kk)) : ""; } catch (e) {}
    this.cfg = cfg;
    await this.ctx.storage.put("cfg", cfg);
    // anyone whose link was revoked or whose username changed is dropped straight away
    this.socks("mod").forEach(w => {
      const at = w.deserializeAttachment(), mod = mods.find(x => x.id === at.mid);
      if (!mod || mod.s !== at.s || (at.tw && at.tw.login !== mod.tw) || (at.kk && at.kk.name !== mod.kk) || (!at.tw && !at.kk)) {
        this.send(w, { t: "err", code: "revoked" }); try { w.close(4003, "revoked"); } catch (e) {}
        return;
      }
      this.send(w, { t: "perm", perm: { ban: mod.ban, feat: mod.feat }, chan: { tw: cfg.tw, kk: cfg.kk } });
    });
    this.toHost({ t: "cfg", cfg, who: this.online() });
  }

  // ----- mods -----
  async helloMod(ws, m) {
    const c = this.cfg, mod = c && c.mods.find(x => x.id === String(m.m || ""));
    if (!mod || mod.s !== String(m.s || "")) { this.send(ws, { t: "err", code: "link" }); return ws.close(4003, "link"); }
    const need = { tw: !!mod.tw, kk: !!mod.kk }, chan = { tw: c.tw, kk: c.kk };
    const got = { tw: null, kk: null }, at = { role: "mod", mid: mod.id, s: mod.s, tw: null, kk: null, b: [] }, bad = {};
    const h = hosts(this.env);
    if (mod.tw && m.tw) {
      try {
        const r = await fetch(h.twId + "/oauth2/validate", { headers: { "Authorization": "OAuth " + m.tw } });
        if (r.ok) {
          const v = await r.json();
          if (v.client_id === this.env.TWITCH_CLIENT_ID) {
            got.tw = low(v.login);
            if (got.tw === mod.tw) at.tw = { tok: String(m.tw), id: String(v.user_id), login: got.tw };
            else bad.tw = got.tw;
          } else bad.tw = "?";
        } else bad.twExpired = true;
      } catch (e) {}
    }
    if (mod.kk && m.kk) {
      try {
        const r = await fetch(h.kkApi + "/public/v1/users", { headers: { "Authorization": "Bearer " + m.kk, "Accept": "application/json" } });
        if (r.ok) {
          const u = ((await r.json()).data || [])[0] || {};
          got.kk = low(u.name);
          if (got.kk === mod.kk) at.kk = { tok: String(m.kk), id: String(u.user_id), name: got.kk };
          else bad.kk = got.kk;
        } else bad.kkExpired = true;
      } catch (e) {}
    }
    if (!at.tw && !at.kk) { this.send(ws, { t: "need", need, chan, bad }); return; }   // stays open so they can sign in and say hello again
    ws.serializeAttachment(at);
    const hostOn = this.socks("host").length > 0;
    this.send(ws, { t: "ok", me: { tw: at.tw && at.tw.login, kk: at.kk && at.kk.name }, need, bad, perm: { ban: mod.ban, feat: mod.feat }, chan, host: hostOn, hist: this.hist, st: this.stats, pin: this.pin, qs: this.qs, rq: this.rq, onst: this.onst });
    this.toHost({ t: "who", on: this.online() });
    this.toHost({ t: "log", e: { ts: Date.now(), mod: at.tw ? at.tw.login : at.kk.name, a: "join" } });
  }

  modOf(a) { return this.cfg && this.cfg.mods.find(x => x.id === a.mid); }

  async fromMod(ws, a, m) {
    const mod = this.modOf(a);
    if (!mod) { this.send(ws, { t: "err", code: "revoked" }); return ws.close(4003, "revoked"); }
    const id = m.id || "";
    const done = (ok, err, extra) => this.send(ws, Object.assign({ t: "res", id, ok: !!ok, err: err || "" }, extra || {}));
    const who = a.tw ? a.tw.login : a.kk.name;
    if (m.t === "feat") {
      if (!mod.feat) return done(false, "You don't have permission to show messages on stream.");
      if (!this.socks("host").length) return done(false, "The streamer's dock is closed.");
      this.toHost({ t: "feat", x: m.x || null, by: who });
      return done(true);
    }
    if (m.t === "say") {
      const text = String(m.text || "").trim().slice(0, 500);
      if (!text) return done(false, "Type a message first.");
      const to = m.to === "twitch" || m.to === "kick" ? [m.to] : ["twitch", "kick"];
      const errs = [];
      for (const p of to) {
        if (p === "twitch" && a.tw && this.cfg.twId) { const e = await this.tw(a, "POST", "/helix/chat/messages", null, { broadcaster_id: this.cfg.twId, sender_id: a.tw.id, message: text }); if (e) errs.push(e); }
        if (p === "kick" && a.kk && this.cfg.kkId) { const e = await this.kk(a, "POST", "/public/v1/chat", { broadcaster_user_id: +this.cfg.kkId, content: text, type: "user" }); if (e) errs.push(e); }
      }
      return errs.length ? done(false, errs[0]) : done(true);
    }
    if (m.t === "act") return this.act(ws, a, mod, m, done, who);
    if (m.t === "sync" && (m.what === "q" || m.what === "rq")) {
      if (!this.socks("host").length) return done(false, "The streamer's dock is closed.");
      this.toHost({ t: "sync", what: m.what, op: String(m.op || "").slice(0, 10), id: String(m.id || "").slice(0, 24), done: !!m.done, by: who });
      return done(true);
    }
  }

  async act(ws, a, mod, m, done, who) {
    const p = m.p, act = m.a, uid = String(m.uid || ""), name = String(m.name || m.user || "").slice(0, 60);
    if (p !== "twitch" && p !== "kick") return done(false, "That platform can't be moderated from here yet.");
    if (p === "twitch" && !a.tw) return done(false, "Sign in with Twitch to moderate Twitch chat.");
    if (p === "kick" && !a.kk) return done(false, "Sign in with Kick to moderate Kick chat.");
    const bid = p === "twitch" ? this.cfg.twId : this.cfg.kkId;
    if (!bid) return done(false, "The streamer hasn't added their " + (p === "twitch" ? "Twitch" : "Kick") + " channel.");
    const secs = Math.max(0, Math.min(1209600, +m.secs || 0)), reason = String(m.reason || "").slice(0, 200);
    if (act === "ban" && !mod.ban) return done(false, "You don't have permission to ban.");
    if (act === "ban" || act === "timeout") {
      const now = Date.now(); a.b = (a.b || []).filter(t => now - t < 60000);
      if (a.b.length >= BAN_LIMIT) return done(false, "Slow down: that's " + BAN_LIMIT + " bans and timeouts in a minute.");
      a.b.push(now); ws.serializeAttachment(a);
    }
    let err = "";
    if (p === "twitch") {
      const q = { broadcaster_id: bid, moderator_id: a.tw.id };
      let tuid = uid;
      if (!tuid && (act === "ban" || act === "timeout" || act === "unban") && m.user) tuid = await this.twUid(a, m.user);
      if (act === "ban" || act === "timeout") {
        if (!tuid) return done(false, "Couldn't find that Twitch user.");
        const data = { user_id: tuid }; if (act === "timeout") data.duration = Math.max(1, secs); if (reason) data.reason = reason;
        err = await this.tw(a, "POST", "/helix/moderation/bans", q, { data });
      } else if (act === "unban") {
        if (!tuid) return done(false, "Couldn't find that Twitch user.");
        err = await this.tw(a, "DELETE", "/helix/moderation/bans", Object.assign({ user_id: tuid }, q));
      } else if (act === "delete") {
        if (!m.msgId) return done(false, "That message can't be deleted.");
        err = await this.tw(a, "DELETE", "/helix/moderation/chat", Object.assign({ message_id: m.msgId }, q));
      } else if (act === "pin") {
        if (!m.msgId) return done(false, "That message can't be pinned.");
        const pq = Object.assign({ message_id: m.msgId }, q); if (secs) pq.duration_seconds = Math.max(30, Math.min(1800, secs));
        err = await this.tw(a, "PUT", "/helix/chat/pins", pq);
        if (err && /already pinned/i.test(err)) err = "";
      } else if (act === "unpin") {
        return this.unpin(a, done);
      } else return done(false, "Unknown action.");
    } else {
      const kid = +uid;
      if (act === "ban" || act === "timeout") {
        if (!kid) return done(false, "Couldn't find that Kick user.");
        const b = { broadcaster_user_id: +bid, user_id: kid }; if (act === "timeout") b.duration = Math.max(1, Math.round(secs / 60)); if (reason) b.reason = reason;
        err = await this.kk(a, "POST", "/public/v1/moderation/bans", b);
      } else if (act === "unban") {
        if (!kid) return done(false, "Couldn't find that Kick user.");
        err = await this.kk(a, "DELETE", "/public/v1/moderation/bans", { broadcaster_user_id: +bid, user_id: kid });
      } else if (act === "delete") {
        if (!m.msgId) return done(false, "That message can't be deleted.");
        err = await this.kk(a, "DELETE", "/public/v1/chat/" + encodeURIComponent(m.msgId));
      } else if (act === "pin") {
        err = "";   // Kick has no pin in its public API: the pin shows in the dock and mod view only
      } else if (act === "unpin") {
        return this.unpin(a, done);
      } else return done(false, "Unknown action.");
    }
    if (err) return done(false, err);
    if (act === "pin") {
      this.pin = { x: m.x || null, by: who, p, msgId: m.msgId || "", until: secs ? Date.now() + secs * 1000 : 0, tw: p === "twitch" ? a.mid : "" };
      await this.ctx.storage.put("pin", this.pin);
      this.toAll({ t: "pin", pin: this.pin });
    }
    this.toHost({ t: "log", e: { ts: Date.now(), mod: who, a: act, p, name, user: String(m.user || ""), uid, secs, reason } });
    done(true);
  }

  async unpin(a, done) {
    const pin = this.pin;
    this.pin = null; await this.ctx.storage.delete("pin"); this.toAll({ t: "pin", pin: null });
    if (pin && pin.p === "twitch" && pin.msgId && this.cfg && this.cfg.twId) {
      // unpin on Twitch with whichever signed-in Twitch mod is to hand
      const w = this.socks("mod").map(s => s.deserializeAttachment()).find(x => x.tw && (!a || x.mid === a.mid)) || this.socks("mod").map(s => s.deserializeAttachment()).find(x => x.tw);
      if (w) await this.tw(w, "DELETE", "/helix/chat/pins", { broadcaster_id: this.cfg.twId, moderator_id: w.tw.id, message_id: pin.msgId });
    }
    if (done) done(true);
  }

  async twUid(a, login) {
    const r = await fetch(hosts(this.env).twApi + "/helix/users?login=" + encodeURIComponent(low(login)), { headers: { "Client-Id": this.env.TWITCH_CLIENT_ID, "Authorization": "Bearer " + a.tw.tok } });
    if (!r.ok) return "";
    const u = ((await r.json()).data || [])[0];
    return u ? String(u.id) : "";
  }

  // one Twitch API call as the mod; returns "" or a plain-English error
  async tw(a, method, path, query, body) {
    const q = query ? "?" + new URLSearchParams(query).toString() : "";
    let r;
    try {
      r = await fetch(hosts(this.env).twApi + path + q, { method, headers: Object.assign({ "Client-Id": this.env.TWITCH_CLIENT_ID, "Authorization": "Bearer " + a.tw.tok }, body ? { "content-type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
    } catch (e) { return "Couldn't reach Twitch. Try again."; }
    if (r.ok) {
      if (path === "/helix/chat/messages") {
        const d = ((await r.json().catch(() => ({}))).data || [])[0];
        if (d && d.is_sent === false) return "Twitch didn't send it" + (d.drop_reason && d.drop_reason.message ? ": " + d.drop_reason.message : ".");
      }
      return "";
    }
    const t = await r.json().catch(() => ({}));
    const msg = String(t.message || "");
    if (r.status === 401) return "Your Twitch sign-in has expired. Sign in again.";
    if (r.status === 403) return "Twitch said no: you're not a mod on this channel, or the sign-in is missing a permission.";
    if (r.status === 409) return msg || "Twitch says that's already done.";
    if (r.status === 429) return "Twitch says slow down. Try again in a moment.";
    return "Twitch: " + (msg || "error " + r.status);
  }

  async kk(a, method, path, body) {
    let r;
    try {
      r = await fetch(hosts(this.env).kkApi + path, { method, headers: Object.assign({ "Authorization": "Bearer " + a.kk.tok, "Accept": "application/json" }, body ? { "content-type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
    } catch (e) { return "Couldn't reach Kick. Try again."; }
    if (r.ok) return "";
    const t = await r.json().catch(() => ({}));
    if (r.status === 401) return "Your Kick sign-in has expired. Sign in again.";
    if (r.status === 403) return "Kick said no: you're not a mod on this channel, or the sign-in is missing a permission.";
    if (r.status === 429) return "Kick says slow down. Try again in a moment.";
    return "Kick: " + (t.message || "error " + r.status);
  }
}
