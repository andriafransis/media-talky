"use strict";
/* ربط قناة يوتيوب بحساب جوجل: تسجيل دخول في المتصفح (PKCE)، وعمل اللايف باسمه وخصوصيته، وقفله في الآخر.
   بيانات الدخول بتتحفظ متشفرة على الجهاز، ومابتتبعتش لشاشة المخرج ولا لأي حد غير جوجل. */
const http = require("http"), crypto = require("crypto");

const SCOPE = "https://www.googleapis.com/auth/youtube";
const SAY = {
  liveStreamingNotEnabled: "اللايف لسه مش متفعّل على القناة. افتح YouTube Studio وفعّله، وممكن ياخد لحد 24 ساعة.",
  livePermissionBlocked: "القناة ممنوعة من اللايف حالياً. راجع YouTube Studio.",
  accessNotConfigured: "خطوة ناقصة: فعّل YouTube Data API v3 في مشروع جوجل، واستنى دقيقة.",
  SERVICE_DISABLED: "خطوة ناقصة: فعّل YouTube Data API v3 في مشروع جوجل، واستنى دقيقة.",
  insufficientPermissions: "جوجل ماخدتش الموافقة كاملة. افصل القناة واربطها تاني، ووافق على كل الصلاحيات.",
  quotaExceeded: "خلصت حصة جوجل المجانية النهارده. استخدم الـ Stream key لحد بكرة.",
  youtubeSignupRequired: "الحساب ده مافيهوش قناة يوتيوب.",
  invalidTitle: "العنوان مش مقبول. قصّره وشيل منه علامات < و >.",
  userRequestsExceedRateLimit: "يوتيوب بيقول محاولات كتير. استنى شوية وجرّب تاني."
};
const b64 = b => b.toString("base64url");
const fail = (code, msg) => Object.assign(new Error(SAY[code] || msg || "يوتيوب رفض الطلب. جرّب تاني."), { code });

module.exports = function youtube({ load, save, fetch, open, base = {} }) {
  const AUTH = base.auth || "https://accounts.google.com/o/oauth2/v2/auth", TOKEN = base.token || "https://oauth2.googleapis.com/token", REVOKE = base.revoke || "https://oauth2.googleapis.com/revoke", API = base.api || "https://www.googleapis.com/youtube/v3/";
  let access = null, server = null, live = null, endT = null;
  const st = () => load() || {};
  const put = o => save({ ...st(), ...o });

  function setClient(text) {
    let j; try { j = JSON.parse(text); } catch { throw new Error("الملف ده مش ملف جوجل. اختار ملف الـ JSON اللي نزل من صفحة Clients."); }
    if (j.web) throw new Error("النوع غلط. اعمل Client جديد واختار نوعه Desktop app.");
    const c = j.installed || {};
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(c.client_id || "")) throw new Error("الملف ده مش ملف جوجل. اختار ملف الـ JSON اللي نزل من صفحة Clients.");
    save({ client: c.client_id, secret: String(c.client_secret || "") }); access = null;
  }

  async function form(url, body) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() }).catch(() => { throw new Error("مفيش وصول لجوجل. راجع النت."); });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (j.error === "invalid_grant") throw Object.assign(new Error("الربط بيوتيوب انتهى. اربط القناة تاني."), { code: "relink" });
      throw new Error("جوجل رفضت الدخول. راجع ملف الـ JSON واعمل الربط من الأول.");
    }
    return j;
  }
  async function token() {
    if (access && access.till > Date.now() + 60000) return access.t;
    const s = st(); if (!s.refresh) throw new Error("القناة مش مربوطة.");
    try { const j = await form(TOKEN, { client_id: s.client, client_secret: s.secret, grant_type: "refresh_token", refresh_token: s.refresh }); access = { t: j.access_token, till: Date.now() + j.expires_in * 1000 }; return access.t; }
    catch (e) { if (e.code === "relink") put({ refresh: "", expired: true }); throw e; }
  }
  async function api(method, path, query, body) {
    const u = new URL(path, API); for (const k in query) u.searchParams.set(k, query[k]);
    const r = await fetch(u.href, { method, headers: { authorization: "Bearer " + await token(), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(e => { throw /[\u0600-\u06ff]/.test(e.message) ? e : new Error("مفيش وصول ليوتيوب. راجع النت."); });
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    const e = j.error || {}, d = (e.errors || [])[0] || {}, det = (e.details || []).find(x => x.reason) || {};
    if (r.status === 401) access = null;
    throw fail(SAY[d.reason] ? d.reason : SAY[det.reason] ? det.reason : d.reason || det.reason);
  }

  function cancel() { if (server) { server.close(); server.closeAllConnections && server.closeAllConnections(); server = null; } }
  async function link() {
    const s = st(); if (!s.client) throw new Error("اختار ملف الـ JSON الأول.");
    cancel();
    const ver = b64(crypto.randomBytes(48)), state = b64(crypto.randomBytes(24)), page = t => `<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>AVA Bigol FOR Live</title><body style="font:20px system-ui;background:#15171b;color:#eef0f3;display:grid;place-items:center;height:90vh;margin:0"><p>${t}</p>`;
    const code = await new Promise((ok, no) => {
      const sv = server = http.createServer((q, r) => {
        const u = new URL(q.url, "http://127.0.0.1"), c = u.searchParams.get("code"), er = u.searchParams.get("error");
        if (u.pathname !== "/" || u.searchParams.get("state") !== state || !(c || er)) { r.statusCode = 404; return r.end(); }
        r.setHeader("content-type", "text/html; charset=utf-8"); r.setHeader("connection", "close");
        r.end(page(c ? "القناة اتربطت. ارجع لبرنامج AVA Bigol FOR Live، واقفل الصفحة دي." : "الربط اتلغى. ارجع للبرنامج وجرّب تاني."));
        c ? ok(c) : no(new Error("الربط اتلغى."));
      });
      sv.on("close", () => no(new Error("الربط اتلغى.")));
      sv.on("error", () => no(new Error("الربط مابدأش. جرّب تاني.")));
      sv.listen(0, "127.0.0.1", () => {
        s.redirect = "http://127.0.0.1:" + sv.address().port;
        const u = new URL(AUTH);
        for (const [k, v] of Object.entries({ client_id: s.client, redirect_uri: s.redirect, response_type: "code", scope: SCOPE, code_challenge: b64(crypto.createHash("sha256").update(ver).digest()), code_challenge_method: "S256", state, access_type: "offline", prompt: "consent" })) u.searchParams.set(k, v);
        open(u.href);
      });
      setTimeout(() => { if (server === sv) cancel(); }, 6 * 60000).unref();
    }).finally(() => setTimeout(cancel, 300));
    const j = await form(TOKEN, { client_id: s.client, client_secret: s.secret, code, code_verifier: ver, grant_type: "authorization_code", redirect_uri: s.redirect });
    if (j.scope && !j.scope.split(" ").includes(SCOPE)) throw fail("insufficientPermissions");
    if (!j.refresh_token) throw new Error("جوجل ماكملتش الربط. جرّب تاني.");
    access = { t: j.access_token, till: Date.now() + j.expires_in * 1000 };
    put({ refresh: j.refresh_token, expired: false, stream: "", last: null });
    try { await channel(); } catch (e) { put({ refresh: "" }); access = null; throw e; }
    return info();
  }
  async function channel() {
    const c = ((await api("GET", "channels", { part: "snippet", mine: "true" })).items || [])[0]; if (!c) throw fail("youtubeSignupRequired");
    put({ name: c.snippet.title, chan: c.id, img: ((c.snippet.thumbnails || {}).default || {}).url || "" });
  }
  const info = () => { const s = st(); return { ready: !!s.client, linked: !!s.refresh, expired: !!s.expired, name: s.name || "", img: s.img || "" }; };
  async function unlink() {
    const s = st(); if (s.refresh) await fetch(REVOKE, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: s.refresh }).toString() }).catch(() => {});
    access = null; save(s.client ? { client: s.client, secret: s.secret } : null);
  }

  /* قناة رفع ثابتة واحدة، وكل لايف جديد بيتركّب عليها */
  async function ingest() {
    const s = st(); let it = null;
    if (s.stream) it = ((await api("GET", "liveStreams", { part: "cdn,status", id: s.stream })).items || [])[0];
    if (!it) { it = await api("POST", "liveStreams", { part: "snippet,cdn,contentDetails,status" }, { snippet: { title: "AVA Bigol FOR Live" }, cdn: { ingestionType: "rtmp", resolution: "variable", frameRate: "variable" }, contentDetails: { isReusable: true } }); put({ stream: it.id }); }
    const g = it.cdn.ingestionInfo; return { id: it.id, url: (g.rtmpsIngestionAddress || g.ingestionAddress).replace(/\/$/, "") + "/" + g.streamName };
  }
  async function prepare({ title, privacy }) {
    await flush();
    const s = st(), up = await ingest();
    if (s.last && Date.now() - s.last.at < 6 * 3600e3) { // البرنامج وقع في النص: نكمل على نفس اللايف بنفس اللينك
      const b = ((await api("GET", "liveBroadcasts", { part: "status", id: s.last.id })).items || [])[0];
      if (b && ["live", "liveStarting"].includes(b.status.lifeCycleStatus)) { live = { id: s.last.id, stream: up.id }; return { url: up.url, link: "https://youtu.be/" + live.id, resumed: true }; }
    }
    title = String(title || "").replace(/[<>]/g, "").trim().slice(0, 100) || "بث مباشر";
    const b = await api("POST", "liveBroadcasts", { part: "snippet,contentDetails,status" }, { snippet: { title, scheduledStartTime: new Date(Date.now() + 5000).toISOString() }, status: { privacyStatus: ["public", "unlisted", "private"].includes(privacy) ? privacy : "unlisted" },
      contentDetails: { enableAutoStart: true, enableAutoStop: false, enableDvr: true, monitorStream: { enableMonitorStream: false } } }); // القفل بإيدينا، عشان قطعة نت ماتقفلش اللايف
    await api("POST", "liveBroadcasts/bind", { part: "id,contentDetails", id: b.id, streamId: up.id });
    live = { id: b.id, stream: up.id }; put({ last: { id: b.id, at: Date.now() } });
    return { url: up.url, link: "https://youtu.be/" + b.id };
  }
  async function watch() { // حالة اللايف وعدد المشاهدين
    if (!live) return null;
    const l = live, [b, v] = await Promise.all([api("GET", "liveBroadcasts", { part: "status", id: l.id }), api("GET", "videos", { part: "liveStreamingDetails", id: l.id })]);
    const n = ((((v.items || [])[0] || {}).liveStreamingDetails) || {}).concurrentViewers;
    return { life: (((b.items || [])[0] || {}).status || {}).lifeCycleStatus || "", viewers: n === undefined ? null : +n };
  }
  async function finish(l) {
    for (let i = 0; i < 3; i++) { try { await api("POST", "liveBroadcasts/transition", { part: "status", id: l.id, broadcastStatus: "complete" }); break; } catch (e) {
      if (e.code === "invalidTransition") { // ماوصلوش صورة أصلاً: نشيل اللايف الفاضي اللي عملناه
        const b = ((await api("GET", "liveBroadcasts", { part: "status", id: l.id }).catch(() => ({}))).items || [])[0];
        if (b && ["created", "ready"].includes(b.status.lifeCycleStatus)) await api("DELETE", "liveBroadcasts", { id: l.id }).catch(() => {});
        break;
      }
      if (["redundantTransition", "relink"].includes(e.code)) break; await new Promise(r => setTimeout(r, 1500)); } }
    const s = st(); if (s.last && s.last.id === l.id) put({ last: null });
  }
  let ending = null;
  function end() { // الناس متأخرة ثواني عن الهوا، فبنستنى قبل ما نقفل اللايف
    const l = live; live = null; if (!l) return;
    ending = l; endT = setTimeout(flush, 12000);
  }
  async function flush() { clearTimeout(endT); const l = ending; ending = null; if (l) await finish(l); }
  return { setClient, link, cancel, unlink, info, prepare, watch, end, flush, abort: async () => { const l = live; live = null; if (l) { await api("DELETE", "liveBroadcasts", { id: l.id }).catch(() => {}); put({ last: null }); } } };
};
