// تبادل — Deno Deploy API (Deno KV). كل النقاط بتتحسب هنا على السيرفر.
const WELCOME = 15, VIP_AT = 60, PEPPER = "tb-pin-9x2k7q";
const TASKPTS: Record<string, number> = { like: 3, comment: 5, view: 2, follow: 5 };
const ADMIN = "tb-adm-7f3k9q2x8m4p1z6v";
const FOUNDER_EMAILS = ["gayman212001@gmail.com"];
const kv = await Deno.openKv();

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,x-admin",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "cache-control": "no-store",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "content-type": "application/json; charset=utf-8" } });
const clean = (s: unknown, n: number) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const labelOf = (t: string) => ({ like: "لايك", comment: "كومنت", view: "مشاهدة", follow: "متابعة" }[t] || "تفاعل");
const isVip = (u: any) => !!(u && (u.lifetimeVip || (u.totalDone || 0) >= VIP_AT));

function detectPlatform(u: string) {
  const s = String(u || "").toLowerCase();
  if (/facebook\.com|fb\.watch|fb\.me/.test(s)) return "facebook";
  if (/instagram\.com|instagr\.am/.test(s)) return "instagram";
  if (/tiktok\.com/.test(s)) return "tiktok";
  if (/youtube\.com|youtu\.be/.test(s)) return "youtube";
  return "other";
}
function normUrl(u: string) {
  try { const x = new URL(String(u).trim()); return (x.hostname.toLowerCase().replace(/^(www|m)\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase(); }
  catch { return String(u || "").trim().toLowerCase(); }
}
async function sha(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const pinHash = (email: string, pin: string) => sha(email.toLowerCase() + ":" + pin + ":" + PEPPER);
const newToken = () => crypto.randomUUID().replace(/-/g, "");
const uid = () => "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function nextId(name: string) {
  const r = await kv.atomic().sum(["seq", name], 1n).commit();
  const v = await kv.get<bigint>(["seq", name]);
  return Number(v.value || 1n) + (r.ok ? 0 : 0);
}
async function getUserByToken(token: string) {
  const idx = await kv.get<string>(["token", token]);
  if (!idx.value) return null;
  const u = await kv.get<any>(["user", idx.value]);
  return u.value ? { ...u.value, _vs: u.versionstamp } : null;
}
async function addLog(userId: string, kind: string, delta: number, text: string) {
  const at = Date.now();
  await kv.set(["log", userId, at, Math.random().toString(36).slice(2, 7)], { kind, delta, text, at });
}
async function recentLogs(userId: string, n: number) {
  const out: any[] = [];
  for await (const e of kv.list({ prefix: ["log", userId] }, { reverse: true, limit: n })) out.push(e.value);
  return out;
}
async function countLogs(userId: string, kind: string, since: number) {
  let n = 0;
  for await (const e of kv.list({ prefix: ["log", userId] })) { const v: any = e.value; if (v.kind === kind && v.at >= since) n++; }
  return n;
}

async function api(req: Request, url: URL): Promise<Response> {
  const p = url.pathname.replace("/api", "");
  let body: any = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { body = {}; } }

  if (p === "/config") return json({ mail: !!Deno.env.get("RESEND_API_KEY"), fb: false, vipAt: VIP_AT, rewards: TASKPTS, welcome: WELCOME });
  if (p === "/health") return json({ ok: true, runtime: "deno" });

  if (p === "/signup" && req.method === "POST") {
    const name = clean(body.name, 30), email = clean(body.email, 80).toLowerCase(), pin = String(body.pin || "");
    if (name.length < 2) return json({ error: "badname" }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "badmail" }, 400);
    if (!/^\d{4,6}$/.test(pin)) return json({ error: "badpin" }, 400);
    const existing = await kv.get<string>(["email", email]);
    if (existing.value) return json({ error: "exists" }, 409);
    const founder = FOUNDER_EMAILS.includes(email);
    const id = uid(), token = newToken(), joined = Date.now();
    const user = { id, name, email, token, pinHash: await pinHash(email, pin), points: WELCOME, joined, totalDone: 0, incoming: 0, founder, lifetimeVip: founder, verified: false };
    const r = await kv.atomic().check({ key: ["email", email], versionstamp: null }).set(["email", email], id).set(["user", id], user).set(["token", token], id).commit();
    if (!r.ok) return json({ error: "exists" }, 409);
    await addLog(id, "welcome", WELCOME, "نقاط ترحيب بيك في تبادل");
    return json({ token, user: pub(user) });
  }

  if (p === "/login" && req.method === "POST") {
    const email = clean(body.email, 80).toLowerCase(), pin = String(body.pin || "");
    const idx = await kv.get<string>(["email", email]);
    if (!idx.value) return json({ error: "notfound" }, 404);
    const u = (await kv.get<any>(["user", idx.value])).value;
    if (!u) return json({ error: "notfound" }, 404);
    if (u.pinHash !== await pinHash(email, pin)) return json({ error: "badpin" }, 401);
    return json({ token: u.token, user: pub(u) });
  }

  if (p === "/state") {
    const u = await getUserByToken(url.searchParams.get("token") || "");
    if (!u) return json({ error: "bad" }, 401);
    const since = Date.now() - 86400000;
    const doneKeys = new Set<string>();
    for await (const e of kv.list({ prefix: ["donekey", u.id] })) doneKeys.add((e.key[2] as string));
    const donePosts = new Set<string>();
    for await (const e of kv.list({ prefix: ["done", u.id] })) donePosts.add((e.key[2] as string));
    const feed: any[] = [];
    for await (const e of kv.list<any>({ prefix: ["post"] })) {
      const p2 = e.value;
      if (!p2 || p2.ownerId === u.id || p2.remaining <= 0) continue;
      if (donePosts.has(p2.id) || doneKeys.has(p2.key)) continue;
      const owner = (await kv.get<any>(["user", p2.ownerId])).value || {};
      feed.push({ id: p2.id, url: p2.url, platform: p2.platform, task: p2.task, title: p2.title, ownerName: p2.ownerName, ownerVip: isVip(owner), ownerFounder: !!owner.founder, remaining: p2.remaining, reward: TASKPTS[p2.task] || 3, createdAt: p2.createdAt });
    }
    feed.sort((a, b) => (Number(b.ownerVip) - Number(a.ownerVip)) || (b.createdAt - a.createdAt));
    const myPosts: any[] = [];
    for await (const e of kv.list<any>({ prefix: ["post"] })) {
      const p2 = e.value;
      if (p2 && p2.ownerId === u.id) myPosts.push({ id: p2.id, url: p2.url, platform: p2.platform, task: p2.task, title: p2.title, slots: p2.slots, remaining: p2.remaining, createdAt: p2.createdAt });
    }
    myPosts.sort((a, b) => b.createdAt - a.createdAt);
    const logs = (await recentLogs(u.id, 30)).map((l) => ({ at: l.at, delta: l.delta, text: l.text }));
    let doneToday = 0, earnedToday = 0;
    for (const l of await recentLogs(u.id, 200)) if (l.kind === "earn" && l.at >= since) { doneToday++; earnedToday += l.delta; }
    const postedToday = myPosts.filter((p2) => p2.createdAt >= since).length;
    return json({
      user: pub(u),
      feed: feed.slice(0, 20),
      myPosts: myPosts.slice(0, 20),
      log: logs,
      stats: { doneToday, earnedToday, postedToday, totalDone: u.totalDone || 0, incoming: u.incoming || 0 },
      limits: { earn: isVip(u) ? 35 : 20, posts: isVip(u) ? 10 : 5, vipAt: VIP_AT },
    });
  }

  if (p === "/post" && req.method === "POST") {
    const u = await getUserByToken(String(body.token || ""));
    if (!u) return json({ error: "bad" }, 401);
    const link = clean(body.url, 300), title = clean(body.title, 70);
    const task = Object.keys(TASKPTS).includes(body.task) ? body.task : "like";
    const slots = [3, 5, 10, 20].includes(Number(body.slots)) ? Number(body.slots) : 10;
    if (!/^https?:\/\/[^\s.]+\.[^\s]{2,}/i.test(link)) return json({ error: "badurl" }, 400);
    if (title.length < 2) return json({ error: "badtitle" }, 400);
    const platform = detectPlatform(link);
    if (platform === "other") return json({ error: "badplatform" }, 400);
    const key = normUrl(link);
    const dup = await kv.get(["postkey", u.id, key]);
    if (dup.value) return json({ error: "duppost" }, 409);
    const since = Date.now() - 86400000;
    let postedToday = 0;
    for await (const e of kv.list<any>({ prefix: ["post"] })) if (e.value?.ownerId === u.id && e.value.createdAt >= since) postedToday++;
    if (postedToday >= (isVip(u) ? 10 : 5)) return json({ error: "manyposts" }, 429);
    const cost = slots * TASKPTS[task];
    const postId = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const userKey = ["user", u.id];
    for (let attempt = 0; attempt < 4; attempt++) {
      const cur = await kv.get<any>(userKey);
      if (!cur.value) return json({ error: "bad" }, 401);
      if (cur.value.points < cost) return json({ error: "points" }, 400);
      const now = Date.now();
      const post = { id: postId, ownerId: u.id, ownerName: cur.value.name, url: link, key, platform, task, title, slots, remaining: slots, createdAt: now };
      const r = await kv.atomic()
        .check(cur)
        .set(userKey, { ...cur.value, points: cur.value.points - cost })
        .check({ key: ["postkey", u.id, key], versionstamp: null })
        .set(["postkey", u.id, key], postId)
        .set(["post", postId], post)
        .commit();
      if (r.ok) { await addLog(u.id, "spend", -cost, "نشر بوست • " + slots + " شخص • " + labelOf(task)); return json({ ok: true, postId, cost, platform, points: cur.value.points - cost }); }
    }
    return json({ error: "server" }, 500);
  }

  if (p === "/done" && req.method === "POST") {
    const u = await getUserByToken(String(body.token || ""));
    if (!u) return json({ error: "bad" }, 401);
    const postId = clean(body.postId, 40);
    const pv = await kv.get<any>(["post", postId]);
    const post = pv.value;
    if (!post) return json({ error: "full" }, 404);
    if (post.ownerId === u.id) return json({ error: "own" }, 400);
    if (post.remaining <= 0) return json({ error: "full" }, 400);
    if ((await kv.get(["done", u.id, postId])).value) return json({ error: "already" }, 400);
    if ((await kv.get(["donekey", u.id, post.key])).value) return json({ error: "already" }, 400);
    const since = Date.now() - 86400000;
    if ((await countLogs(u.id, "earn", since)) >= (isVip(u) ? 35 : 20)) return json({ error: "cap" }, 429);
    const reward = TASKPTS[post.task] || 3;
    const uKey = ["user", u.id];
    for (let attempt = 0; attempt < 4; attempt++) {
      const curU = await kv.get<any>(uKey);
      const curP = await kv.get<any>(["post", postId]);
      if (!curU.value || !curP.value) return json({ error: "server" }, 500);
      if (curP.value.remaining <= 0) return json({ error: "full" }, 400);
      const ownerV = await kv.get<any>(["user", curP.value.ownerId]);
      const now = Date.now();
      const atom = kv.atomic()
        .check(curU).check(curP)
        .check({ key: ["done", u.id, postId], versionstamp: null })
        .set(["done", u.id, postId], true)
        .check({ key: ["donekey", u.id, post.key], versionstamp: null })
        .set(["donekey", u.id, post.key], postId)
        .set(uKey, { ...curU.value, points: curU.value.points + reward, totalDone: (curU.value.totalDone || 0) + 1 })
        .set(["post", postId], { ...curP.value, remaining: curP.value.remaining - 1 });
      if (ownerV.value) atom.set(["user", curP.value.ownerId], { ...ownerV.value, incoming: (ownerV.value.incoming || 0) + 1 });
      const r = await atom.commit();
      if (r.ok) {
        await addLog(u.id, "earn", reward, labelOf(post.task) + " على بوست " + post.ownerName);
        await addLog(post.ownerId, "incoming", 0, "تفاعل جديد على بوستك: " + String(post.title).slice(0, 30));
        return json({ ok: true, points: reward, balance: curU.value.points + reward, vip: isVip(curU.value) });
      }
    }
    return json({ error: "server" }, 500);
  }

  if (p === "/admin/grant" && req.method === "POST") {
    if (req.headers.get("x-admin") !== ADMIN) return json({ error: "no" }, 403);
    const email = clean(body.email, 80).toLowerCase();
    const idx = await kv.get<string>(["email", email]);
    if (!idx.value) return json({ error: "notfound" }, 404);
    const cur = await kv.get<any>(["user", idx.value]);
    if (!cur.value) return json({ error: "notfound" }, 404);
    const founder = body.founder === undefined ? !!cur.value.founder : !!body.founder;
    const lifetimeVip = body.lifetimeVip === undefined ? !!cur.value.lifetimeVip : !!body.lifetimeVip;
    const next = { ...cur.value, founder, lifetimeVip };
    const r = await kv.atomic().check(cur).set(["user", idx.value], next).commit();
    if (!r.ok) return json({ error: "retry" }, 409);
    return json({ ok: true, user: pub(next) });
  }

  return json({ error: "notfound" }, 404);
}

function pub(u: any) {
  return { id: u.id, name: u.name, email: u.email, points: u.points, joined: u.joined, totalDone: u.totalDone || 0, vip: isVip(u), founder: !!u.founder, verified: !!u.verified };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (url.pathname.startsWith("/api/")) {
    try { return await api(req, url); } catch (e) { console.error(e); return json({ error: "server" }, 500); }
  }
  return new Response("tabadul api", { headers: { "content-type": "text/plain; charset=utf-8" } });
});
