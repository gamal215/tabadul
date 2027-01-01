// تبادل — Vercel serverless API. Storage: Upstash Redis REST (UPSTASH_REDIS_REST_URL / _TOKEN).
// كل النقاط بتتحسب هنا على السيرفر. مفيش أي مفتاح سري في الواجهة.
const WELCOME = 15, VIP_AT = 60, PEPPER = "tb-pin-9x2k7q";
const TASKPTS = { like: 3, comment: 5, view: 2, follow: 5 };
const ADMIN = "tb-adm-7f3k9q2x8m4p1z6v";
const FOUNDER_EMAILS = ["gayman212001@gmail.com"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,x-admin",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "cache-control": "no-store"
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "content-type": "application/json; charset=utf-8" } });
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const labelOf = (t) => ({ like: "لايك", comment: "كومنت", view: "مشاهدة", follow: "متابعة" }[t] || "تفاعل");
const isVip = (u) => !!(u && (u.vip === "1" || Number(u.totalDone || 0) >= VIP_AT));

function detectPlatform(u) {
  const s = String(u || "").toLowerCase();
  if (/facebook\.com|fb\.watch|fb\.me/.test(s)) return "facebook";
  if (/instagram\.com|instagr\.am/.test(s)) return "instagram";
  if (/tiktok\.com/.test(s)) return "tiktok";
  if (/youtube\.com|youtu\.be/.test(s)) return "youtube";
  return "other";
}
function normUrl(u) {
  try { const x = new URL(String(u).trim()); return (x.hostname.toLowerCase().replace(/^(www|m)\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase(); }
  catch { return String(u || "").trim().toLowerCase(); }
}
async function sha(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const pinHash = (email, pin) => sha(email.toLowerCase() + ":" + pin + ":" + PEPPER);
const newToken = () => crypto.randomUUID().replace(/-/g, "");

async function redis(cmds) {
  const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("no-store");
  const r = await fetch(url + "/pipeline", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error("store " + r.status);
  const out = await r.json();
  return out.map((x) => (x && "result" in x ? x.result : null));
}
async function hget(key) {
  const [flat] = await redis([["HGETALL", key]]);
  if (!Array.isArray(flat) || !flat.length) return null;
  const o = {};
  for (let i = 0; i < flat.length; i += 2) o[flat[i]] = flat[i + 1];
  return o;
}
async function getJSON(key) { const [v] = await redis([["GET", key]]); if (!v) return null; try { return JSON.parse(v); } catch { return null; } }
async function setJSON(key, val) { await redis([["SET", key, JSON.stringify(val)]]); }
async function addLog(userId, kind, delta, text) {
  await redis([["LPUSH", "log:" + userId, JSON.stringify({ kind, delta, text, at: Date.now() })], ["LTRIM", "log:" + userId, 0, 199]]);
}
async function logs(userId) { const [v] = await redis([["LRANGE", "log:" + userId, 0, 199]]); return (v || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean); }
async function userByToken(token) {
  if (!token) return null;
  const [id] = await redis([["GET", "tok:" + token]]);
  if (!id) return null;
  const u = await hget("u:" + id);
  return u ? { ...u, id } : null;
}
function pub(u) { return { id: u.id, name: u.name, email: u.email, points: Number(u.points || 0), joined: Number(u.joined || 0), totalDone: Number(u.totalDone || 0), vip: isVip(u), founder: u.founder === "1", verified: u.verified === "1" }; }

export default async function handler(req) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/^\/api/, "") || "/";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  let body = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { body = {}; } }
  try {
    if (p === "/config") return json({ mail: !!process.env.RESEND_API_KEY, fb: false, vipAt: VIP_AT, rewards: TASKPTS, welcome: WELCOME });
    if (p === "/health") return json({ ok: true, runtime: "vercel" });

    if (p === "/signup" && req.method === "POST") {
      const name = clean(body.name, 30), email = clean(body.email, 80).toLowerCase(), pin = String(body.pin || "");
      if (name.length < 2) return json({ error: "badname" }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "badmail" }, 400);
      if (!/^\d{4,6}$/.test(pin)) return json({ error: "badpin" }, 400);
      const [taken] = await redis([["GET", "email:" + email]]);
      if (taken) return json({ error: "exists" }, 409);
      const [n] = await redis([["INCR", "seq:user"]]);
      const id = "u" + n, token = newToken(), founder = FOUNDER_EMAILS.includes(email) ? "1" : "0";
      const [ok] = await redis([
        ["SET", "email:" + email, id, "NX"],
        ["SET", "tok:" + token, id],
        ["HSET", "u:" + id, "name", name, "email", email, "token", token, "pin", await pinHash(email, pin), "points", String(WELCOME), "joined", String(Date.now()), "totalDone", "0", "incoming", "0", "founder", founder, "vip", founder, "verified", "0"]
      ]);
      if (ok === null) return json({ error: "exists" }, 409);
      await addLog(id, "welcome", WELCOME, "نقاط ترحيب بيك في تبادل");
      const u = await hget("u:" + id);
      return json({ token, user: pub({ ...u, id }) });
    }

    if (p === "/login" && req.method === "POST") {
      const email = clean(body.email, 80).toLowerCase(), pin = String(body.pin || "");
      const [id] = await redis([["GET", "email:" + email]]);
      if (!id) return json({ error: "notfound" }, 404);
      const u = await hget("u:" + id);
      if (!u) return json({ error: "notfound" }, 404);
      if (u.pin !== await pinHash(email, pin)) return json({ error: "badpin" }, 401);
      return json({ token: u.token, user: pub({ ...u, id }) });
    }

    if (p === "/state") {
      const u = await userByToken(url.searchParams.get("token") || "");
      if (!u) return json({ error: "bad" }, 401);
      const [postIds] = await redis([["SMEMBERS", "posts"]]);
      const ids = (postIds || []).slice(-200);
      const feed = [], mine = [];
      const doneFlags = await redis(ids.map((pid) => ["EXISTS", "d:" + u.id + ":" + pid]));
      const doneKeys = await redis([["SMEMBERS", "dk:" + u.id]]);
      const dkSet = new Set(doneKeys || []);
      const posts = ids.length ? await redis(ids.map((pid) => ["GET", "p:" + pid])) : [];
      const owners = {};
      for (let i = 0; i < ids.length; i++) {
        let post; try { post = JSON.parse(posts[i]); } catch { continue; }
        if (!post) continue;
        if (post.ownerId === u.id) { mine.push(post); continue; }
        if (Number(post.remaining) <= 0) continue;
        if (doneFlags[i] || dkSet.has(post.key)) continue;
        if (!owners[post.ownerId]) owners[post.ownerId] = await hget("u:" + post.ownerId) || {};
        const o = owners[post.ownerId];
        feed.push({ id: post.id, url: post.url, platform: post.platform, task: post.task, title: post.title, ownerName: post.ownerName, ownerVip: isVip(o), ownerFounder: o.founder === "1", remaining: Number(post.remaining), reward: TASKPTS[post.task] || 3, createdAt: Number(post.createdAt) });
      }
      feed.sort((a, b) => (Number(b.ownerVip) - Number(a.ownerVip)) || (b.createdAt - a.createdAt));
      mine.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
      const all = await logs(u.id);
      const since = Date.now() - 86400000;
      const doneToday = all.filter((l) => l.kind === "earn" && l.at >= since).length;
      const earnedToday = all.filter((l) => l.kind === "earn" && l.at >= since).reduce((s, l) => s + Number(l.delta || 0), 0);
      const postedToday = mine.filter((x) => Number(x.createdAt) >= since).length;
      return json({
        user: pub(u),
        feed: feed.slice(0, 20),
        myPosts: mine.slice(0, 20).map((x) => ({ id: x.id, url: x.url, platform: x.platform, task: x.task, title: x.title, slots: Number(x.slots), remaining: Number(x.remaining), createdAt: Number(x.createdAt) })),
        log: all.slice(0, 30).map((l) => ({ at: l.at, delta: Number(l.delta), text: l.text })),
        stats: { doneToday, earnedToday, postedToday, totalDone: Number(u.totalDone || 0), incoming: Number(u.incoming || 0) },
        limits: { earn: isVip(u) ? 35 : 20, posts: isVip(u) ? 10 : 5, vipAt: VIP_AT }
      });
    }

    if (p === "/post" && req.method === "POST") {
      const u = await userByToken(String(body.token || ""));
      if (!u) return json({ error: "bad" }, 401);
      const link = clean(body.url, 300), title = clean(body.title, 70);
      const task = Object.keys(TASKPTS).includes(body.task) ? body.task : "like";
      const slots = [3, 5, 10, 20].includes(Number(body.slots)) ? Number(body.slots) : 10;
      if (!/^https?:\/\/[^\s.]+\.[^\s]{2,}/i.test(link)) return json({ error: "badurl" }, 400);
      if (title.length < 2) return json({ error: "badtitle" }, 400);
      const platform = detectPlatform(link);
      if (platform === "other") return json({ error: "badplatform" }, 400);
      const key = normUrl(link);
      const [dupe] = await redis([["SISMEMBER", "mine:" + u.id, key]]);
      if (dupe) return json({ error: "duppost" }, 409);
      const since = Date.now() - 86400000;
      const [postIds] = await redis([["SMEMBERS", "posts"]]);
      let postedToday = 0;
      if (postIds && postIds.length) {
        const minePosts = await redis(postIds.map((pid) => ["GET", "p:" + pid]));
        postedToday = minePosts.filter((v) => { try { const o = JSON.parse(v); return o && o.ownerId === u.id && Number(o.createdAt) >= since; } catch { return false; } }).length;
      }
      if (postedToday >= (isVip(u) ? 10 : 5)) return json({ error: "manyposts" }, 429);
      const cost = slots * TASKPTS[task];
      if (Number(u.points) < cost) return json({ error: "points" }, 400);
      const [n] = await redis([["INCR", "seq:post"]]);
      const postId = "p" + n;
      const post = { id: postId, ownerId: u.id, ownerName: u.name, url: link, key, platform, task, title, slots, remaining: slots, createdAt: Date.now() };
      await redis([
        ["SADD", "posts", postId],
        ["SET", "p:" + postId, JSON.stringify(post)],
        ["HINCRBY", "u:" + u.id, "points", -cost],
        ["SADD", "mine:" + u.id, key]
      ]);
      await addLog(u.id, "spend", -cost, "نشر بوست • " + slots + " شخص • " + labelOf(task));
      return json({ ok: true, postId, cost, platform, points: Number(u.points) - cost });
    }

    if (p === "/done" && req.method === "POST") {
      const u = await userByToken(String(body.token || ""));
      if (!u) return json({ error: "bad" }, 401);
      const postId = clean(body.postId, 40);
      const post = await getJSON("p:" + postId);
      if (!post) return json({ error: "full" }, 404);
      if (post.ownerId === u.id) return json({ error: "own" }, 400);
      if (Number(post.remaining) <= 0) return json({ error: "full" }, 400);
      const all = await logs(u.id);
      const since = Date.now() - 86400000;
      if (all.filter((l) => l.kind === "earn" && l.at >= since).length >= (isVip(u) ? 35 : 20)) return json({ error: "cap" }, 429);
      const reward = TASKPTS[post.task] || 3;
      const [gotPost, gotKey] = await redis([["SET", "d:" + u.id + ":" + postId, "1", "NX"], ["SET", "dk:" + u.id + ":" + post.key, postId, "NX"]]);
      if (gotPost === null || gotKey === null) return json({ error: "already" }, 400);
      const [left] = await redis([["HINCRBY", "p:" + postId, "remaining", -1]]);
      if (Number(left) < 0) { await redis([["HINCRBY", "p:" + postId, "remaining", 1]]); return json({ error: "full" }, 400); }
      const [pts] = await redis([["HINCRBY", "u:" + u.id, "points", reward], ["HINCRBY", "u:" + u.id, "totalDone", 1], ["HINCRBY", "u:" + post.ownerId, "incoming", 1]]);
      await addLog(u.id, "earn", reward, labelOf(post.task) + " على بوست " + post.ownerName);
      await addLog(post.ownerId, "incoming", 0, "تفاعل جديد على بوستك: " + String(post.title).slice(0, 30));
      return json({ ok: true, points: reward, balance: Number(pts), vip: isVip(u) });
    }

    if (p === "/admin/grant" && req.method === "POST") {
      if (req.headers.get("x-admin") !== ADMIN) return json({ error: "no" }, 403);
      const email = clean(body.email, 80).toLowerCase();
      const [id] = await redis([["GET", "email:" + email]]);
      if (!id) return json({ error: "notfound" }, 404);
      const u = await hget("u:" + id);
      if (!u) return json({ error: "notfound" }, 404);
      const founder = body.founder === undefined ? u.founder : (body.founder ? "1" : "0");
      const vip = body.lifetimeVip === undefined ? u.vip : (body.lifetimeVip ? "1" : "0");
      await redis([["HSET", "u:" + id, "founder", founder, "vip", vip]]);
      return json({ ok: true, user: pub({ ...u, id, founder, vip }) });
    }

    return json({ error: "notfound" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: e && e.message === "no-store" ? "nostore" : "server" }, 500);
  }
}
