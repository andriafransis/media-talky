"use strict";
/* ميديا توكي
   M = المخرج (كلام وأوامر)   L = المصور (استقبال الأوامر)   V = كاميرا المصور لـ OBS   O = صفحة OBS
   الصورة والصوت بيمشوا مباشرة بين الأجهزة. الصورة لـ OBS على اتصال منفصل عن المخرج، فلو شاشة المخرج قفلت الصورة ماتتأثرش. */

// 3 صفحات بتشتغل بنفس الملف: director/ للمخرج، camera/ للمصور، والصفحة الرئيسية لـ OBS.
// كل صفحة فيها شاشاتها بس، واللي مش موجود بيترد بداله عنصر فاضي.
const APP = document.body.dataset.app || "home";
const ROOT = new URL(document.body.dataset.root || "./", location.href.split(/[?#]/)[0]).href;
const ghosts = {};
const $ = id => document.getElementById(id) || (ghosts[id] = ghosts[id] || document.createElement("input"));
const CFG = window.TALKY_CONFIG || {};
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const store = {
  get(k, d) { try { const v = localStorage.getItem("talky." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("talky." + k, JSON.stringify(v)); } catch { /* التخزين مقفول */ } }
};
const randomCode = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => ALPHABET[b % 32]).join("");
const cleanCode = s => (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const validCode = (s, n) => s.length === n && [...s].every(c => ALPHABET.includes(c));
const masterId = room => "mtalky-" + room;
const slotId = (room, n) => "mtalky-" + room + "-v" + n;
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// كود الفريق متولد من مفتاح المخرج، واللي معاه الكود مايقدرش يعرف المفتاح
async function roomFromKey(key) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("media-talky:" + key)));
  return [...h.slice(0, 8)].map(b => ALPHABET[b % 32]).join("");
}
function show(id) {
  document.querySelectorAll(".view").forEach(v => { v.hidden = v.id !== id; });
  window.scrollTo(0, 0);
}
async function keepScreenOn() {
  try { if (navigator.wakeLock && !document.hidden) await navigator.wakeLock.request("screen"); } catch { /* مش مدعوم */ }
}
// عداد جوه Worker: المتصفح مابيبطّأهوش لما الصفحة تروح الخلفية
function every(ms, fn) {
  try {
    const w = new Worker(URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: "text/javascript" })));
    w.onmessage = fn;
  } catch { setInterval(fn, ms); }
}
function stayAlive() { // قفل بيقول للمتصفح إن الصفحة شغالة ومايجمّدهاش
  if (navigator.locks) navigator.locks.request("talky-" + randomCode(6), () => new Promise(() => {})).catch(() => {});
}
// سيرفر التعارف وقع؟ نرجعله من غير ما نقفل الاتصالات الشغالة
function autoReconnect(peer, alive) {
  peer.on("disconnected", () => setTimeout(() => {
    if (alive() && peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch { /* المراقب هيعيد */ } }
  }, 2000));
}
const pcState = call => (call && call.peerConnection ? call.peerConnection.connectionState : "closed");

function tone(ctx, out, notes, vol = .22) {
  let t = ctx.currentTime + .02;
  for (const [f, d] of notes) {
    if (f) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .01);
      g.gain.setValueAtTime(vol, t + d - .02); g.gain.linearRampToValueAtTime(0, t + d);
      o.connect(g).connect(out); o.start(t); o.stop(t + d);
    }
    t += d;
  }
  return t;
}

/* ---------- سيرفر الريلاي: للكاميرات اللي على 4G أو شبكة تانية ----------
   بياناته متخزنة عند المخرج وبتتبعت جوه لينكات الدعوة و OBS، مش مكتوبة في الـ Repository. */
let relay = store.get("relay", null);
function parseRelay(text) { // يقبل نص iceServers زي ما بيتنسخ من موقع الخدمة
  const urls = [...new Set(text.match(/turns?:[\w.-]+(?::\d+)?(?:\?transport=\w+)?/g) || [])].filter(u => !/:53(\?|$)/.test(u)).slice(0, 4);
  const pick = k => (text.match(new RegExp(`["']?${k}["']?\\s*[:=]\\s*["']([^"']+)["']`)) || [])[1];
  const u = pick("username"), c = pick("credential");
  return urls.length && u && c ? { urls, u, c } : null;
}
const packRelay = () => (relay ? "&t=" + btoa(JSON.stringify(relay)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");
function unpackRelay(t) {
  try { const o = JSON.parse(atob(t.replace(/-/g, "+").replace(/_/g, "/"))); return Array.isArray(o.urls) && o.urls.every(x => /^turns?:/.test(x)) && o.u && o.c ? o : null; } catch { return null; }
}
const peerOpts = extra => ({ ...CFG.peer, ...(relay ? { config: { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: relay.urls, username: relay.u, credential: relay.c }] } } : {}), ...extra });

/* لف الصورة: r = درجات اللف المطلوبة عشان تبقى معدولة */
function applyRot(v, r) { v.dataset.r = r; layVideo(v); }
function layVideo(v) { // pip = الكاميرا صغيرة في الركن فوق العرض
  const r = +v.dataset.r || 0, side = r % 180 !== 0, pip = v.dataset.pip === "1", W = pip ? "27vw" : "100vw", H = pip ? "27vh" : "100vh";
  Object.assign(v.style, { inset: "auto", left: pip ? "16.5vw" : "50%", top: pip ? "71.5vh" : "50%", width: side ? H : W, height: side ? W : H, transform: `translate(-50%,-50%) rotate(${r}deg)` });
}

/* ---------- الجرافيك: نفس الرسم على OBS وعلى شاشة الهوا عند المخرج ---------- */
const GFX0 = { color: "#ffb833", lt: null, logo: "", logoOn: false, logo2: "", logo2On: false, logo3: "", logo3On: false, occ: "", occOn: false, logoSize: 14, card: null, black: false, bar: null, clock: false, tagMode: "none", tag: "" };
function drawGfx(box, g) {
  if (!box.firstChild) {
    box.className = "gfx";
    box.innerHTML = '<div class="col cl"><img class="logo l1" alt=""><span class="tag"></span></div><div class="col cr"><div><img class="logo l3" alt=""><img class="logo l2" alt=""></div><span class="occ"></span></div><div class="top"><time class="clock"></time></div><div class="lt"><b></b><span></span></div><div class="bar"><b></b><div><p></p></div></div><div class="slate"><strong></strong><time></time></div><div class="black"></div>';
  }
  redrawGfx.set(box, g);
  const q = c => box.querySelector(c), on = (c, v) => q(c).classList.toggle("on", !!v);
  box.style.setProperty("--brand", /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : GFX0.color);
  if (g.lt) { q(".lt b").textContent = g.lt.n; q(".lt span").textContent = g.lt.t; q(".lt span").hidden = !g.lt.t; }
  for (const [c, src, show] of [[".l1", g.logo, g.logoOn], [".l2", g.logo2, g.logo2On], [".l3", g.logo3, g.logo3On]]) { // الكنيسة شمال، والشفيعة والمناسبة يمين
    if (/^data:image\//.test(src) && q(c).getAttribute("src") !== src) q(c).src = src;
    on(c, show && src);
  }
  box.style.setProperty("--logo", Math.max(6, Math.min(26, +g.logoSize || 14)));
  if (g.card) { q(".slate strong").textContent = g.card.text; q(".slate time").dataset.until = g.card.until || ""; }
  on(".lt", g.lt); on(".slate", g.card); on(".black", g.black);
  const tag = { live: "مباشر", off: "غير مباشر", rec: "مسجّل" }[g.tag] || "";
  if (tag) { q(".tag").textContent = tag; q(".tag").dataset.k = g.tag; }
  q(".occ").textContent = g.occ || ""; on(".occ", g.occOn && g.occ);
  on(".tag", tag); on(".clock", g.clock); on(".bar", g.bar && g.bar.on);
  box.dataset.bar = g.bar && g.bar.on ? "1" : ""; box.dataset.size = g.bar && g.bar.size === "l" ? "l" : "m";
  if (g.bar && g.bar.on) {
    const p = q(".bar p"), end = q(".top").offsetWidth, key = JSON.stringify([g.bar, end, box.clientWidth]);
    q(".bar div").style.marginLeft = end + "px"; // مكان الساعة والعلامة محجوز
    q(".bar b").textContent = g.bar.label; q(".bar b").hidden = !g.bar.label;
    if (p.dataset.key !== key) { p.dataset.key = key; p.textContent = g.bar.text; runBar(p, g.bar.move); }
  }
  tickClocks();
}
function runBar(p, move) { // العربي بيتحرك من الشمال لليمين
  p.style.animation = "none"; p.style.fontSize = ""; p.classList.toggle("fixed", !move);
  const W = p.parentNode.clientWidth, w = p.scrollWidth;
  if (!move && W && w > W * .94) { // الثابت الطويل يصغر شوية، ولو لسه مش مكفي يتحرك
    const k = W * .94 / w;
    if (k > .7) p.style.fontSize = k + "em"; else { move = true; p.classList.remove("fixed"); }
  }
  if (!move || !W) { if (move) p.dataset.key = ""; return; }
  p.style.setProperty("--from", -w + "px"); p.style.setProperty("--to", W + "px"); void p.offsetWidth;
  p.style.animation = `crawl ${((w + W) / (W * .08)).toFixed(1)}s linear infinite`;
}
const redrawGfx = new Map();                        // يعيد القياس لما المقاس يتغير أو الخط يحمّل
const refit = () => redrawGfx.forEach((g, box) => { const p = box.querySelector(".bar p"); if (p) p.dataset.key = ""; drawGfx(box, g); });
window.addEventListener("resize", refit);
if (document.fonts) document.fonts.addEventListener("loadingdone", refit);
const mmss = ms => { const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = n => String(n).padStart(2, "0"); return (h ? h + ":" : "") + x(m) + ":" + x(t % 60); };
function tickClocks() {
  const now = new Date().toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" });
  document.querySelectorAll(".clock").forEach(e => { e.textContent = now; });
  document.querySelectorAll(".slate time").forEach(e => { const u = +e.dataset.until; e.hidden = !u; if (u) e.textContent = mmss(u - Date.now()); });
}
setInterval(tickClocks, 500);

/* ============================== المخرج ============================== */
const DEFAULT_CUES = ["استعد", "ثبّت الكادر", "كمّل كده", "زووم إن", "زووم أوت", "ظبّط الفوكس",
  "يمين شوية", "شمال شوية", "ارفع شوية", "نزّل شوية", "كادر واسع", "كادر قريب"].map((text, i) => ({ id: "c" + i, text }));
const M = { on: false, key: "", room: "", peer: null, stream: null, ctx: null, src: null, gate: null, meter: null, talking: false, lock: false, live: new Map(), sel: new Set(), air: null, waits: new Map() };
const P = { conn: null, since: 0, live: null };             // شاشة المين في OBS
let G = { ...GFX0, ...store.get("gfx", {}) };                 // الجرافيك اللي على الهوا
let people = store.get("people", []), slates = store.get("slates", [{ text: "هنبدأ بعد قليل", min: 5 }, { text: "راجعين حالاً", min: 0 }, { text: "شكراً للمشاهدة", min: 0 }]);
let members = store.get("members", {});                                 // uid -> {name, num, muted, byMaster}
let cues = store.get("cues", DEFAULT_CUES);
const clips = new Map();                           // id -> AudioBuffer
const cards = new Map();                           // uid -> عناصر الكارت

/* تسجيلات الأوامر محفوظة على جهاز المخرج */
const db = {
  open: () => new Promise((ok, no) => { const r = indexedDB.open("talky", 1); r.onupgradeneeded = () => r.result.createObjectStore("clips"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }),
  async run(mode, fn) { const d = await db.open(); return new Promise((ok, no) => { const t = d.transaction("clips", mode), r = fn(t.objectStore("clips")); t.oncomplete = () => { ok(r.result); d.close(); }; t.onerror = () => no(t.error); }); }
};
async function toClip(blob) { // يشيل السكوت من الأول والآخر ويظبط العلو
  const b = await M.ctx.decodeAudioData(await blob.arrayBuffer()), x = b.getChannelData(0);
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (peak < .01) throw new Error("silent");
  const th = peak * .08, pad = b.sampleRate * .06 | 0;
  let s = 0, e = x.length - 1;
  while (Math.abs(x[s]) < th) s++;
  while (Math.abs(x[e]) < th) e--;
  s = Math.max(0, s - pad); e = Math.min(x.length, e + pad * 2);
  const out = M.ctx.createBuffer(1, e - s, b.sampleRate), y = out.getChannelData(0), g = .9 / peak;
  for (let i = 0; i < y.length; i++) y[i] = x[s + i] * g;
  return out;
}
async function loadClips() {
  try {
    const [keys, vals] = [await db.run("readonly", s => s.getAllKeys()), await db.run("readonly", s => s.getAll())];
    for (let i = 0; i < keys.length; i++) try { clips.set(keys[i], await toClip(vals[i])); } catch { /* تسجيل تالف */ }
  } catch { /* مفيش تخزين */ }
  renderCues();
}

async function openMic() {
  const id = store.get("mic", "");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(id ? { deviceId: { ideal: id } } : {}) } });
  if (M.stream) M.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  if (M.src) M.src.disconnect();
  M.stream = stream;
  const track = stream.getAudioTracks()[0];
  track.enabled = M.talking;
  track.onended = () => {
    if (!M.on) return;
    stopTalk();
    openMic().catch(() => netStatus("الميكروفون وقف، افتح الصفحة تاني", false));
  };
  M.src = M.ctx.createMediaStreamSource(stream);
  M.src.connect(M.gate); M.src.connect(M.meter);
}

async function startMaster() {
  $("m-err").textContent = "";
  if (!navigator.mediaDevices) { $("m-err").textContent = "الميكروفون محتاج الصفحة تتفتح بلينك https."; return; }
  $("m-start").disabled = true;
  try {
    if (!M.ctx) {
      M.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
      M.gate = M.ctx.createGain(); M.gate.gain.value = 0;
      M.bus = M.ctx.createDynamicsCompressor();     // يوحّد علو صوت المخرج
      M.gate.connect(M.bus);
      M.meter = M.ctx.createAnalyser(); M.meter.fftSize = 512;
    }
    M.ctx.resume();
    try { await openMic(); } catch { M.stream = null; }  // من غير مايك: يشوف ويبعت أوامر عادي
  } catch {
    $("m-err").textContent = "المتصفح ده مش مدعوم. افتح اللينك في Chrome.";
    return;
  } finally { $("m-start").disabled = false; }
  M.key = store.get("key", "") || randomCode(16); store.set("key", M.key);
  M.room = await roomFromKey(M.key);
  M.air = store.get("main", null);
  M.on = true;
  show("v-master");
  M.pvw = null; M.pip = null; $("mix-ms").value = store.get("mix", "500");
  drawGfx($("pgm-gfx"), G); paintGfx();
  renderCams(); renderCues(); paintTalk(); loadClips();
  if (!M.stream) lastLine("مفيش مايك شغال. دوس زرار الكلام عشان نجرب تاني", true);
  keepScreenOn(); stayAlive();
  every(2000, masterTick); every(400, sourceThumbs);
  every(1000, () => { if (DOC.canvas) { const g = DOC.canvas.getContext("2d"); g.drawImage(DOC.canvas, 0, 0, 1, 1, 0, 0, 1, 1); } }); // يفضل يبعت الصفحة الثابتة
  paintSrcTab(); renderMixer(true); paintInputs();
  findCaps(false).then(d => d.forEach(x => { if (caps[x.deviceId].on) startCap(x, true); }));
  listInputs().then(() => { for (const u in INPUTS) if (inputs[u] && inputs[u].on) startInput(u); }).catch(() => {});
  connectMaster();
}
function netStatus(text, ok) { $("m-net").textContent = text; $("m-net").classList.toggle("ok", ok); }

function connectMaster() {
  if (M.peer) M.peer.destroy();
  netStatus("بيتصل…", false);
  const peer = M.peer = new Peer(masterId(M.room), peerOpts({ token: "k" + M.key.slice(0, 10) }));
  let retry = null;
  peer.on("open", () => { netStatus("متصل", true); $("m-net").append(el("b", "", M.room)); });
  peer.on("connection", addMember);
  peer.on("disconnected", () => { if (M.peer === peer && !peer.destroyed) netStatus("النت قطع، بيرجع…", false); });
  autoReconnect(peer, () => M.peer === peer && M.on);
  peer.on("error", e => {
    if (M.peer !== peer) return;
    if (e.type === "unavailable-id") netStatus("الغرفة مفتوحة على جهاز تاني", false);
    if (peer.destroyed && !retry) retry = setTimeout(() => { if (M.peer === peer && M.on) connectMaster(); }, 4000);
  });
}

function freeNum(want) {
  const used = new Set(Object.values(members).map(m => m.num));
  if (want && !used.has(want)) return want;
  let n = 1; while (used.has(n)) n++;
  return n;
}
function addMember(conn) {
  const meta = conn.metadata || {}, uid = String(meta.uid || conn.peer).slice(0, 40);
  const stuck = setTimeout(() => {
    if (conn.open || M.live.has(uid)) return;
    const t = `موبايل ${String(meta.name || "").slice(0, 24)} لقى الغرفة، بس الشبكة مانعة الاتصال. خليه على نفس الواي فاي، أو ضيف سيرفر ريلاي من الإعدادات`;
    lastLine(t, true); $("m-hint").textContent = t; $("m-hint").classList.add("warn");
  }, 9000);
  conn.on("open", () => {
    clearTimeout(stuck);
    const old = M.live.get(uid);
    if (old) dropMember(old);
    const name = String(meta.name || "").slice(0, 24);
    const s = members[uid] = members[uid] || { name, muted: false };
    if (!s.num) s.num = freeNum(Math.floor(+meta.num) || 0);
    if (name && !s.byMaster) s.name = name;
    store.set("members", members);

    // كل كاميرا ليها خط صوت لوحدها، فالكلام والأوامر يروحوا للي المخرج يختاره
    const dest = M.ctx.createMediaStreamDestination(), voice = M.ctx.createGain();
    dest.channelCount = 1; voice.gain.value = 0;
    M.bus.connect(voice).connect(dest);
    const call = M.peer.call(conn.peer, dest.stream);
    const m = { uid, conn, call, dest, voice, seen: Date.now(), playing: false, vol: 100, rtt: 0, cam: !!meta.cam };
    M.live.set(uid, m);
    route(); ping(m); renderCams();
  });
  conn.on("data", d => {
    const m = M.live.get(uid);
    if (!m || m.conn !== conn || !d) return;
    m.seen = Date.now();
    if (d.t === "pong") {
      Object.assign(m, { stale: false, playing: !!d.playing, vol: +d.vol || 0, bat: d.bat, chg: !!d.chg, cam: !!d.cam, mic: !!d.mic, obs: !!d.obs, res: String(d.res || "").slice(0, 12), q: d.q, camErr: !!d.camErr, cell: !!d.cell });
      m.obsAir = typeof d.air === "boolean" ? d.air : null;
      if (d.ts) m.rtt = Date.now() - d.ts;
      renderCams();
    } else if (d.t === "ack") gotAck(d.id, uid);
    else if (d.t === "ok") { m.okUntil = Date.now() + 5000; lastLine(`كاميرا ${members[uid].num}: تمام`); renderCams(); setTimeout(renderCams, 5100); }
    else if (d.t === "thumb" && d.b) {
      const c = cards.get(uid), url = URL.createObjectURL(new Blob([d.b], { type: "image/jpeg" }));
      if (!c) return URL.revokeObjectURL(url);
      const prev = c.img.src; c.img.src = url; c.img.hidden = false; if (uid === M.air || uid === M.pvw || uid === M.pip) paintMonitors();
      if (prev) URL.revokeObjectURL(prev);
    }
  });
  const gone = () => { const m = M.live.get(uid); if (m && m.conn === conn) lost(m); };
  conn.on("close", gone); conn.on("error", gone);
}
function lost(m) {
  dropMember(m); renderCams();
  const s = members[m.uid];
  if (s && M.on) { lastLine(`كاميرا ${s.num} قطعت`, true); tone(M.ctx, M.ctx.destination, [[520, .12], [0, .05], [390, .2]], .12); }
}
function dropMember(m) {
  M.live.delete(m.uid);
  try { m.voice.disconnect(); m.call.close(); m.conn.close(); } catch { /* مقفول أصلاً */ }
}
const send = (m, msg) => { if (m.conn.open) m.conn.send(msg); };
const isMuted = uid => !!(members[uid] && members[uid].muted);
const targets = () => [...M.live.values()].filter(m => (!M.sel.size || M.sel.has(m.uid)) && !isMuted(m.uid));
/* ---------- مصادر غير الموبايلات: عرض PDF، شاشة، فيديو، ومايك الكمبيوتر ----------
   كل مصدر بيتبعت لشاشة المين كأنه كاميرا، فالقطع والمزج شغالين عليه عادي. */
const S = { peer: null, items: new Map() };
const isSrc = uid => typeof uid === "string" && uid.startsWith("s-");
const avail = uid => M.live.has(uid) || S.items.has(uid);
const label = uid => (members[uid] ? "كاميرا " + members[uid].num : S.items.has(uid) ? S.items.get(uid).name : "");
const pipBase = uid => uid === "s-doc" || uid === "s-screen"; // الكاميرا الصغيرة فوق العرض والشاشة بس
const pipOn = uid => !!uid && M.pip === uid && pipBase(M.air);
function addSource(uid, name, stream, { audioOnly = false, el: view = null } = {}) {
  const old = S.items.get(uid);
  if (old) { dropSrc(old); if (old.stream !== stream) old.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); }
  const it = { uid, name, stream, audioOnly, view, conn: null, call: null, since: 0, badAt: 0 };
  if (!view && !audioOnly) { it.view = document.createElement("video"); it.view.muted = true; it.view.srcObject = stream; it.view.play().catch(() => {}); }
  S.items.set(uid, it);
  linkSources(); renderCams(); renderMixer();
}
function dropSrc(it) { const c = it.conn, k = it.call; it.conn = it.call = null; it.badAt = 0; if (k) k.close(); if (c) c.close(); }
function removeSource(uid) {
  const it = S.items.get(uid);
  if (!it) return;
  dropSrc(it); it.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  S.items.delete(uid);
  if (M.pvw === uid) M.pvw = null;
  if (M.air === uid) { setAir(null); lastLine("المصدر اللي على الهوا اتقفل. اختار كاميرا", true); }
  renderCams(); renderMixer();
}
function linkSources() {
  if (!S.items.size || !progUp()) return;
  if (!S.peer || S.peer.destroyed) {
    const p = S.peer = new Peer(peerOpts());
    p.on("open", linkSources); p.on("error", () => {}); autoReconnect(p, () => S.peer === p);
    return;
  }
  if (!S.peer.open) return;
  const now = Date.now();
  for (const it of S.items.values()) {
    const ok = it.conn && it.conn.open && pcState(it.call) === "connected";
    if (ok) { it.badAt = 0; continue; }
    if (it.call && ["disconnected", "failed"].includes(pcState(it.call))) it.badAt = it.badAt || now;
    if (it.badAt ? now - it.badAt < 4000 : now - it.since < 7000) continue;
    dropSrc(it); it.since = now;
    const id = slotId(M.room, "main"), conn = it.conn = S.peer.connect(id, { reliable: true, metadata: { uid: it.uid } });
    conn.on("data", d => {
      if (it.conn !== conn || !d || d.t !== "ready") return;
      const call = it.call = S.peer.call(id, it.stream, { metadata: { uid: it.uid }, sdpTransform: preferH264 }), pc = call.peerConnection, set = pc.setRemoteDescription.bind(pc);
      pc.setRemoteDescription = x => set({ type: x.type, sdp: boost(x.sdp).replace(/useinbandfec=1/g, "useinbandfec=1;maxaveragebitrate=160000") }).catch(() => set(x));
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState !== "connected") return;
        const v = pc.getSenders().find(x => x.track && x.track.kind === "video");
        if (v) { const q = v.getParameters(); if (q.encodings && q.encodings.length) { q.encodings[0].maxBitrate = 14e6; q.degradationPreference = "maintain-resolution"; v.setParameters(q).catch(() => {}); } }
        renderCams();
      });
    });
    conn.on("close", () => { if (it.conn === conn) { dropSrc(it); it.since = Date.now() - 5000; } });
  }
}
let srcBusy = false;
const srcCanvas = document.createElement("canvas"); srcCanvas.width = 640; srcCanvas.height = 360;
async function sourceThumbs() {
  if (!M.on || srcBusy || !S.items.size) return;
  srcBusy = true;
  try {
    for (const it of [...S.items.values()]) {
      const v = it.view, c = cards.get(it.uid);
      if (!v || !c) continue;
      const w = v.videoWidth || v.width, h = v.videoHeight || v.height;
      if (!w || !h) continue;
      const g = srcCanvas.getContext("2d"), k = Math.min(640 / w, 360 / h);
      g.fillRect(0, 0, 640, 360); g.drawImage(v, (640 - w * k) / 2, (360 - h * k) / 2, w * k, h * k);
      const b = await new Promise(ok => srcCanvas.toBlob(ok, "image/jpeg", .7)), prev = c.img.src;
      c.img.src = URL.createObjectURL(b); c.img.hidden = false; paintMonitors();
      if (prev) URL.revokeObjectURL(prev);
    }
  } finally { srcBusy = false; }
}
function renderSources() {
  const list = [...S.items.values()].filter(i => !i.audioOnly);
  for (const it of list) if (!cards.has(it.uid)) cards.set(it.uid, makeCard(it.uid));
  $("srcs").replaceChildren(...list.map(it => {
    const c = cards.get(it.uid), air = isAir(it.uid);
    c.li.className = "cam src" + (air ? " air" : M.pvw === it.uid ? " pvw" : "");
    c.n.textContent = { "s-doc": "عرض", "s-screen": "شاشة", "s-video": "فيديو" }[it.uid] || "سلك " + it.uid.slice(5); c.name.textContent = it.title || it.name;
    c.st.textContent = progUp() && pcState(it.call) !== "connected" ? "بيتصل…" : "";
    c.lamp.textContent = air ? "على الهوا" : "حوّلها لايف"; c.pick.setAttribute("aria-label", it.name);
    return c.li;
  }));
}

/* العرض: PDF أو صور */
const DOC = { canvas: null, pages: [], n: 0, pdf: null, job: 0 };
function docCanvas() {
  if (DOC.canvas) return DOC.canvas;
  const c = DOC.canvas = document.createElement("canvas"); c.width = 1920; c.height = 1080;
  const g = c.getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, 1920, 1080);
  return c;
}
async function drawPage(i, W, H) { // يرجع صورة الصفحة بالمقاس المطلوب
  const pg = DOC.pages[i], c = document.createElement("canvas");
  if (pg.img) { const k = Math.min(W / pg.img.width, H / pg.img.height); c.width = pg.img.width * k; c.height = pg.img.height * k; c.getContext("2d").drawImage(pg.img, 0, 0, c.width, c.height); return c; }
  const page = await DOC.pdf.getPage(pg.p), v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(W / v1.width, H / v1.height) });
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  return c;
}
async function openDoc(files) {
  const msg = t => { $("d-msg").textContent = t; }, job = ++DOC.job, list = [...files];
  if (list.some(f => /\.(pptx?|odp|key)$/i.test(f.name))) return msg("افتح الملف في PowerPoint واحفظه PDF (File ← Save As ← PDF) واختاره هنا. لو فيه حركات، استخدم «شارك شاشة أو نافذة».");
  msg("بيفتح…");
  try {
    const pdf = list.find(f => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (pdf) {
      const lib = await import(ROOT + "vendor/pdf.min.mjs");
      lib.GlobalWorkerOptions.workerSrc = ROOT + "vendor/pdf.worker.min.mjs";
      DOC.pdf = await lib.getDocument({ data: await pdf.arrayBuffer(), isEvalSupported: false }).promise;
      DOC.pages = Array.from({ length: DOC.pdf.numPages }, (_, i) => ({ p: i + 1 }));
    } else {
      const imgs = [];
      for (const f of list) imgs.push({ img: await createImageBitmap(f) });
      if (!imgs.length) throw new Error();
      DOC.pages = imgs;
    }
  } catch { return msg("الملف مافتحش. جرّب PDF أو صور."); }
  msg("");
  const c = docCanvas();
  if (!S.items.has("s-doc")) { const st = c.captureStream(5); st.getVideoTracks()[0].contentHint = "text"; addSource("s-doc", "العرض", st, { el: c }); }
  S.items.get("s-doc").title = pdf_name(list[0].name);
  await showPage(0); if (!M.pvw && M.air !== "s-doc") choose("s-doc");
  $("d-strip").replaceChildren(...DOC.pages.map((_, i) => { const b = el("button", "pg"); b.setAttribute("aria-label", "صفحة " + (i + 1)); b.append(el("i", "", i + 1)); b.onclick = () => showPage(i); return b; }));
  paintDoc();
  for (let i = 0; i < DOC.pages.length && job === DOC.job; i++) { try { const t = await drawPage(i, 240, 135), b = $("d-strip").children[i]; if (job === DOC.job && b) b.prepend(t); } catch { /* صفحة تالفة */ } }
}
const pdf_name = n => n.replace(/\.[^.]+$/, "").slice(0, 24);
async function showPage(i) {
  if (i < 0 || i >= DOC.pages.length) return;
  DOC.n = i; paintDoc();
  try {
    const t = await drawPage(i, 1920, 1080);
    if (DOC.n !== i) return;
    const g = docCanvas().getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, 1920, 1080); g.drawImage(t, (1920 - t.width) / 2, (1080 - t.height) / 2);
  } catch { $("d-msg").textContent = "الصفحة دي مافتحتش."; }
}
function paintDoc() {
  const n = DOC.pages.length;
  $("d-ctl").hidden = !n; $("d-count").textContent = n ? `${DOC.n + 1} من ${n}` : "";
  $("d-prev").disabled = DOC.n === 0; $("d-next").disabled = DOC.n >= n - 1;
  [...$("d-strip").children].forEach((b, i) => { b.setAttribute("aria-current", String(i === DOC.n)); if (i === DOC.n) b.scrollIntoView({ block: "nearest", inline: "nearest" }); });
}
$("d-file").onchange = e => { const f = [...e.target.files]; e.target.value = ""; if (f.length) openDoc(f); };
$("d-prev").onclick = () => showPage(DOC.n - 1);
$("d-next").onclick = () => showPage(DOC.n + 1);
$("d-close").onclick = () => { DOC.job++; DOC.pages = []; DOC.pdf = null; DOC.canvas = null; $("d-strip").replaceChildren(); removeSource("s-doc"); paintDoc(); };

/* شاشة أو نافذة (PowerPoint بحركاته) */
$("x-screen").onclick = async () => {
  if (S.items.has("s-screen")) { removeSource("s-screen"); return paintSrcTab(); }
  try {
    const st = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: true }), t = st.getVideoTracks()[0];
    t.contentHint = "detail"; t.onended = () => { removeSource("s-screen"); paintSrcTab(); };
    addSource("s-screen", "الشاشة", st); if (M.air !== "s-screen") choose("s-screen");
    $("x-msg").textContent = "";
  } catch (e) { if (e.name !== "NotAllowedError") $("x-msg").textContent = "مشاركة الشاشة مش شغالة على الجهاز ده. استخدم Chrome على الكمبيوتر."; }
  paintSrcTab();
};

/* كاميرات متوصلة بالكمبيوتر: كارت كابتشر SDI أو HDMI أو RCA لـ USB، أو ويب كام */
const caps = store.get("caps", {});                  // deviceId -> {n, on, name}
const capUid = id => "s-cap" + caps[id].n;
async function findCaps(ask) {
  $("c-msg").textContent = "";
  try {
    let d = (await navigator.mediaDevices.enumerateDevices()).filter(x => x.kind === "videoinput");
    if (ask && (!d.length || d.some(x => !x.label))) { // أسماء الأجهزة بتظهر بعد إذن الكاميرا
      const t = await navigator.mediaDevices.getUserMedia({ video: true }); t.getTracks().forEach(x => x.stop());
      d = (await navigator.mediaDevices.enumerateDevices()).filter(x => x.kind === "videoinput");
    }
    d = d.filter(x => x.deviceId);
    for (const x of d) if (!caps[x.deviceId]) { const used = Object.values(caps).map(c => c.n); let n = 1; while (used.includes(n)) n++; caps[x.deviceId] = { n, on: false, name: "" }; }
    store.set("caps", caps); paintCaps(d);
    if (ask && !d.length) $("c-msg").textContent = "مفيش كارت كابتشر أو كاميرا ظاهرين. اتأكد إن الـ USB متوصل، وإن الويندوز شايفه.";
    return d;
  } catch (e) {
    if (ask) $("c-msg").textContent = e.name === "NotAllowedError" ? "اسمح بالكاميرا من علامة القفل جنب اللينك." : e.name === "NotFoundError" ? "مفيش كارت كابتشر أو كاميرا متوصلين." : "الكارت مشغول. شيله من OBS أو أي برنامج تاني وجرّب.";
    return [];
  }
}
let capDevs = [];
function paintCaps(d = capDevs) {
  capDevs = d;
  $("c-list").replaceChildren(...d.map(x => {
    const c = caps[x.deviceId], on = S.items.has(capUid(x.deviceId)), li = el("li"), inp = el("input"), b = el("button", "key gkey", on ? "وقّفها" : "شغّلها");
    inp.value = c.name; inp.placeholder = x.label || "كاميرا " + c.n; inp.maxLength = 24; inp.setAttribute("aria-label", "اسم الكاميرا"); inp.title = x.label;
    inp.onchange = () => { c.name = inp.value.trim(); store.set("caps", caps); const it = S.items.get(capUid(x.deviceId)); if (it) { it.name = c.name || "كاميرا سلك " + c.n; it.title = c.name; renderCams(); renderMixer(true); } };
    b.setAttribute("aria-pressed", String(on)); b.onclick = () => (on ? stopCap(x.deviceId) : startCap(x));
    li.append(inp, b);
    return li;
  }));
}
async function startCap(x, quiet) {
  const c = caps[x.deviceId], uid = capUid(x.deviceId);
  const mate = (await navigator.mediaDevices.enumerateDevices()).find(a => a.kind === "audioinput" && a.groupId && a.groupId === x.groupId); // صوت الكارت نفسه
  const video = { deviceId: { exact: x.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  try {
    let st;
    try { st = await navigator.mediaDevices.getUserMedia({ video, audio: mate ? { deviceId: { exact: mate.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false }); }
    catch { st = await navigator.mediaDevices.getUserMedia({ video }); }
    const t = st.getVideoTracks()[0]; t.contentHint = "motion";
    addSource(uid, c.name || "كاميرا سلك " + c.n, st); S.items.get(uid).title = c.name || x.label.replace(/\s*\(.*\)$/, "").slice(0, 24);
    t.onended = () => { removeSource(uid); paintCaps(); lastLine("كاميرا السلك اتفصلت، راجع كابل الـ USB", true); };
    c.on = true; store.set("caps", caps); $("c-msg").textContent = "";
  } catch { if (!quiet) $("c-msg").textContent = "الكارت مافتحش. لو شغال في OBS أو برنامج تاني، شيله من هناك الأول."; }
  paintCaps();
}
function stopCap(id) { removeSource(capUid(id)); caps[id].on = false; store.set("caps", caps); paintCaps(); }
$("c-find").onclick = () => findCaps(true);
navigator.mediaDevices && navigator.mediaDevices.addEventListener && navigator.mediaDevices.addEventListener("devicechange", () => { if (M.on) { findCaps(false); listInputs().catch(() => {}); } });

/* فيديو مسجل */
const VID = document.createElement("video"); VID.playsInline = true;
$("y-file").onchange = async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  $("y-msg").textContent = ""; removeSource("s-video");
  if (VID.src) URL.revokeObjectURL(VID.src);
  VID.src = URL.createObjectURL(f); VID.loop = $("y-loop").checked;
  try {
    await new Promise((ok, no) => { VID.onloadeddata = ok; VID.onerror = no; });
    VID.muted = true; await VID.play(); VID.pause(); VID.currentTime = 0; VID.muted = false; VID.volume = 0;
    const st = VID.captureStream();
    addSource("s-video", "الفيديو", st, { el: VID }); S.items.get("s-video").title = pdf_name(f.name);
    if (M.air !== "s-video") choose("s-video");
  } catch { $("y-msg").textContent = "الفيديو ده مش مدعوم. جرّب MP4."; }
  paintSrcTab();
};
$("y-play").onclick = () => { VID.paused ? VID.play() : VID.pause(); };
$("y-back").onclick = () => { VID.currentTime = 0; };
$("y-loop").onchange = e => { VID.loop = e.target.checked; };
$("y-close").onclick = () => { VID.pause(); removeSource("s-video"); paintSrcTab(); };
["play", "pause", "ended", "timeupdate"].forEach(n => VID.addEventListener(n, () => { $("y-play").textContent = VID.paused ? "شغّل" : "وقّف"; $("y-left").textContent = VID.duration ? "فاضل " + mmss((VID.duration - VID.currentTime) * 1000) : ""; }));
function paintSrcTab() {
  $("x-screen").textContent = S.items.has("s-screen") ? "وقّف مشاركة الشاشة" : "شارك شاشة أو نافذة";
  $("y-ctl").hidden = !S.items.has("s-video");
  const cams = Object.keys(members).filter(u => M.live.has(u)), sel = $("pip-cam"), want = M.pip || "";
  sel.replaceChildren(new Option("من غير كاميرا", ""), ...cams.map(u => new Option(label(u) + " " + members[u].name, u))); sel.value = cams.includes(want) ? want : "";
}
$("pip-cam").onchange = e => { M.pip = e.target.value || null; sendPip(); };
function sendPip() { if (progUp()) P.conn.send({ t: "pip", uid: M.pip || null }); for (const m of M.live.values()) ping(m); renderCams(); }

/* ---------- ميكسر الصوت اللي طالع على البث ---------- */
let X = { v: 100, mute: false, ch: {}, ...store.get("mixer", {}) };
const isInput = uid => uid === "s-pc" || uid === "s-mic";
const chan = (x, uid) => ({ mode: isInput(uid) ? "on" : isSrc(uid) ? "follow" : x.def || "follow", v: 100, d: 0, ...(x.ch[uid] || {}) });
const meters = new Map();
let mixSig = "";
function sendMix() { store.set("mixer", X); if (progUp()) P.conn.send({ t: "mix", x: X }); }
const audible = u => { const m = chan(X, u).mode; return !X.mute && (m === "on" || (m === "follow" && isAir(u))); };
function renderMixer(force) {
  const rows = [], cams = Object.keys(members).filter(u => M.live.has(u) && M.live.get(u).cam).sort((a, b) => members[a].num - members[b].num);
  for (const u of ["s-pc", "s-mic"]) if (S.items.has(u)) rows.push({ u, name: S.items.get(u).name, mic: true });
  for (const it of S.items.values()) if (!isInput(it.uid) && it.stream.getAudioTracks().length) rows.push({ u: it.uid, name: it.name, mic: true });
  for (const u of cams) rows.push({ u, name: label(u) + " " + members[u].name, mic: !!M.live.get(u).mic });
  const sig = JSON.stringify([rows, X.out, X.def]);
  if (sig !== mixSig || force) { mixSig = sig; buildMixer(rows, cams); }
  for (const li of $("mix-list").querySelectorAll("[data-uid]")) li.dataset.on = audible(li.dataset.uid) ? "1" : "";
}
function buildMixer(rows, cams) {
  meters.clear();
  // اختيار سريع: مين اللي صوته طالع على اللايف
  const opts = [["s-pc", "ساوند الكنيسة"], ["s-mic", "المايك"], ["follow", "صوت الكاميرا اللي على الهوا"], ...cams.map(u => [u, "صوت " + label(u) + " بس"])];
  $("a-out").replaceChildren(...opts.map(([v, t]) => { const b = el("button", "key gkey", t); b.setAttribute("aria-pressed", String(X.out === v)); b.onclick = () => pickOut(v); return b; }));
  const strip = (name, uid, get, set, extra) => {
    const li = el("li"), top = el("div", "row"), n = el("b", "grow", name), sl = el("input"), mt = el("div", "meter"), bar = el("i");
    if (uid !== "*") li.dataset.uid = uid;
    sl.type = "range"; sl.min = 0; sl.max = 150; sl.value = get(); sl.setAttribute("aria-label", "مستوى " + name);
    sl.oninput = () => { set(+sl.value); sendMix(); };
    mt.append(bar); meters.set(uid, bar); top.append(n, ...extra); li.append(top, sl, mt);
    return li;
  };
  const mute = el("button", "key gkey", "كتم الكل"); mute.setAttribute("aria-pressed", String(X.mute));
  mute.onclick = () => { X.mute = !X.mute; mute.setAttribute("aria-pressed", String(X.mute)); sendMix(); renderMixer(); };
  $("mix-list").replaceChildren(strip("الصوت الرئيسي", "*", () => X.v, v => { X.v = v; }, [mute]), ...rows.map(w => {
    const set = o => { X.ch[w.u] = { ...chan(X, w.u), ...o }; };
    if (!w.mic) {
      const li = el("li", "row"), b = el("button", "key", "افتح مايك الموبايل");
      b.onclick = () => askMic(w.u);
      li.append(el("b", "grow", w.name), b); return li;
    }
    const sel = el("select"); sel.setAttribute("aria-label", "تشغيل " + w.name);
    if (!isInput(w.u)) sel.append(new Option("مع الصورة", "follow"));
    sel.append(new Option("طالع دايماً", "on"), new Option("مقفول", "off")); sel.value = chan(X, w.u).mode;
    sel.onchange = () => { set({ mode: sel.value }); X.out = ""; sendMix(); renderMixer(true); };
    const li = strip(w.name, w.u, () => chan(X, w.u).v, v => set({ v }), [sel]);
    if (isInput(w.u)) { // الصورة بتوصل متأخرة شوية عن الصوت المباشر، فبنأخره لحد ما يركب عليها
      const lb = el("label", "delay"), t = el("span"), d = el("input"), say = () => { t.textContent = "تأخير الصوت " + d.value + " ملّي ثانية"; };
      d.type = "range"; d.min = 0; d.max = 800; d.step = 20; d.value = chan(X, w.u).d; say();
      d.oninput = () => { say(); set({ d: +d.value }); sendMix(); };
      lb.append(t, d); li.append(lb);
    }
    return li;
  }));
}
function askMic(u) {
  if (isAir(u)) return lastLine("انقل الكاميرا من الهوا الأول، عشان الصورة هتقطع لحظة", true);
  if (M.live.has(u)) send(M.live.get(u), { t: "mic", on: true });
  lastLine("المصور لازم يوافق على المايك من موبايله");
}
async function pickOut(v) {
  if (isInput(v) && !S.items.has(v) && !(await startInput(v))) return;
  const keep = u => ({ v: chan(X, u).v, d: chan(X, u).d });
  for (const u of ["s-pc", "s-mic"]) X.ch[u] = { ...keep(u), mode: u === v ? "on" : "off" };
  X.def = v === "follow" ? "follow" : "off";
  for (const u in X.ch) if (!isSrc(u)) X.ch[u] = { v: X.ch[u].v, d: 0 };
  if (members[v]) { X.ch[v] = { ...keep(v), mode: "on" }; if (M.live.has(v) && !M.live.get(v).mic) askMic(v); }
  X.out = v; sendMix(); renderMixer(true);
}
/* مدخلين من الكمبيوتر: ساوند الكنيسة (الميكسر) زي ما هو، والمايك بتنضيف الدوشة */
const INPUTS = { "s-pc": { name: "ساوند الكنيسة", dev: "a-dev", btn: "a-pc" }, "s-mic": { name: "المايك", dev: "a-dev2", btn: "a-mic" } };
const inputs = store.get("inputs", {});
async function startInput(uid) {
  const k = INPUTS[uid], id = $(k.dev).value, voice = uid === "s-mic";
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: voice, autoGainControl: voice, ...(id ? { deviceId: { exact: id } } : {}) } });
    addSource(uid, k.name, st, { audioOnly: true });
    st.getAudioTracks()[0].onended = () => { removeSource(uid); paintInputs(); lastLine(k.name + " اتفصل", true); };
    inputs[uid] = { id, on: true }; store.set("inputs", inputs); $("a-msg").textContent = ""; paintInputs();
    return true;
  } catch { $("a-msg").textContent = k.name + ": المدخل ده مش شغال. اختار غيره من القايمة."; paintInputs(); return false; }
}
function stopInput(uid) { removeSource(uid); inputs[uid] = { ...inputs[uid], on: false }; store.set("inputs", inputs); paintInputs(); }
function paintInputs() { for (const u in INPUTS) { const on = S.items.has(u), b = $(INPUTS[u].btn); b.textContent = on ? "وقّفه" : "شغّله"; b.setAttribute("aria-pressed", String(on)); } }
for (const u in INPUTS) {
  $(INPUTS[u].btn).onclick = () => (S.items.has(u) ? stopInput(u) : startInput(u));
  $(INPUTS[u].dev).onchange = () => { inputs[u] = { ...inputs[u], id: $(INPUTS[u].dev).value }; store.set("inputs", inputs); if (S.items.has(u)) startInput(u); };
}
async function listInputs() {
  const d = (await navigator.mediaDevices.enumerateDevices()).filter(x => x.kind === "audioinput" && x.deviceId !== "communications");
  for (const u in INPUTS) {
    const sel = $(INPUTS[u].dev), want = (inputs[u] && inputs[u].id) || sel.value;
    sel.replaceChildren(...d.map((x, i) => new Option(x.label || "مدخل " + (i + 1), x.deviceId))); if (d.some(x => x.deviceId === want)) sel.value = want;
  }
}
// لو مايك المخرج هو نفسه اللي طالع على اللايف: يتكتم على اللايف وهو بيدي الأوامر
function guardTalk() {
  const dev = t => t && t.getSettings().deviceId, mine = M.stream && dev(M.stream.getAudioTracks()[0]);
  for (const u in INPUTS) { const it = S.items.get(u), t = it && it.stream.getAudioTracks()[0]; if (t) t.enabled = !(M.talking && dev(t) === mine); }
}
function onLevels(l) { for (const [u, bar] of meters) { const v = Math.min(1, l[u] || 0); bar.dataset.v = v; bar.style.clipPath = `inset(0 0 0 ${(100 - Math.sqrt(v) * 100).toFixed(0)}%)`; } }

function linkProgram() {
  if (P.conn && P.conn.open) return;
  if (!M.peer || !M.peer.open || Date.now() - P.since < 5000) return;
  P.since = Date.now();
  if (P.conn) P.conn.close();
  const c = P.conn = M.peer.connect(slotId(M.room, "main"), { reliable: true });
  c.on("open", () => { if (M.air) c.send({ t: "main", uid: M.air }); c.send({ t: "gfx", g: G }); c.send({ t: "pip", uid: M.pip || null }); c.send({ t: "mix", x: X }); linkSources(); renderCams(); });
  c.on("data", d => { if (P.conn === c && d && d.t === "lvl") return onLevels(d.l || {});
    if (P.conn === c && d && d.t === "state") { if (!M.air && d.uid) { M.air = d.uid; store.set("main", M.air); } P.live = d.live === undefined ? null : d.live; renderCams(); } });
  c.on("close", () => { if (P.conn === c) { P.conn = null; P.live = null; renderCams(); } });
}
const progUp = () => !!(P.conn && P.conn.open);
const isAir = uid => { if (progUp()) return M.air === uid || pipOn(uid); const m = M.live.get(uid); return m && m.obs && m.obsAir !== null ? m.obsAir : M.air === uid; };
function ping(m) {
  const s = members[m.uid] || {};
  send(m, { t: "ping", ts: Date.now(), num: s.num, talking: M.talking && targets().includes(m), air: M.air === m.uid || pipOn(m.uid), nxt: M.pvw === m.uid && progUp(), mon: M.air === m.uid || M.pvw === m.uid || pipOn(m.uid) });
}
function route() {
  const to = new Set(targets());
  for (const m of M.live.values()) m.voice.gain.setTargetAtTime(to.has(m) ? 1 : 0, M.ctx.currentTime, .008);
}
function masterTick() {
  if (!M.on) return;
  if (M.ctx.state !== "running") M.ctx.resume();
  linkProgram(); linkSources();
  for (const m of [...M.live.values()]) {
    ping(m);
    const quiet = Date.now() - m.seen;
    if (quiet > 30000) lost(m);
    else if (quiet > 8000 && !m.stale) { m.stale = true; renderCams(); }
  }
}

/* دوسة على كاميرا: تروح للمعاينة والأوامر تبقى رايحة لها. دوسة تانية: الأوامر ترجع للكل */
function choose(uid) {
  if (isSrc(uid)) { if (M.air !== uid) M.pvw = uid; return targetChanged(); }
  const again = M.sel.size === 1 && M.sel.has(uid) && (M.pvw === uid || M.air === uid);
  M.sel = new Set(again ? [] : [uid]);
  if (M.air !== uid) M.pvw = uid;
  targetChanged();
}
function take(mix) {
  if (!M.pvw || !avail(M.pvw)) return lastLine("اختار كاميرا للمعاينة الأول", true);
  goLive(M.pvw, mix);
}
function paintMonitors() {
  for (const [id, uid] of [["pgm", M.air], ["pvw", M.pvw]]) {
    const c = uid && avail(uid) && cards.get(uid), src = c && !c.img.hidden ? c.img.src : "", img = $(id + "-img");
    if (src && img.getAttribute("src") !== src) img.src = src;
    img.hidden = !src;
    $(id + "-name").textContent = uid && members[uid] ? `${members[uid].num}  ${members[uid].name}` : label(uid);
  }
  const pc = pipOn(M.pip) && M.live.has(M.pip) && cards.get(M.pip), pi = $("pgm-pip");
  if (pc && !pc.img.hidden && pi.getAttribute("src") !== pc.img.src) pi.src = pc.img.src;
  pi.hidden = !(pc && !pc.img.hidden);
  $("take-cut").disabled = $("take-mix").disabled = !(M.pvw && avail(M.pvw));
  $("m-mon").classList.toggle("off", !progUp());
  $("pgm-note").hidden = progUp();
}

/* كروت الكاميرات */
function makeCard(uid) {
  const li = el("li"), pick = el("button", "pick"), img = el("img"), n = el("span", "n"), meta = el("span", "meta"), who = el("span", "who"), name = el("b"), st = el("span"), lamp = el("button", "lamp");
  img.alt = ""; img.hidden = true;
  who.append(name, st); pick.append(img, n, meta, who); li.append(pick, lamp);
  const more = () => { M.sel.has(uid) ? M.sel.delete(uid) : M.sel.add(uid); targetChanged(); }; // Ctrl أو دوسة طويلة = أكتر من كاميرا
  pick.onclick = e => (e.ctrlKey || e.metaKey ? more() : choose(uid));
  pick.oncontextmenu = e => { e.preventDefault(); more(); };
  lamp.onclick = () => goLive(uid);
  return { li, pick, img, n, meta, name, st, lamp };
}
function renderCams() {
  const ids = Object.keys(members).sort((a, b) => members[a].num - members[b].num);
  for (const [uid, c] of cards) if (!members[uid] && !S.items.has(uid)) { c.li.remove(); cards.delete(uid); }
  ids.forEach((uid, i) => {
    let c = cards.get(uid);
    if (!c) cards.set(uid, c = makeCard(uid));
    if ($("cams").children[i] !== c.li) $("cams").insertBefore(c.li, $("cams").children[i] || null);
    const s = members[uid], m = M.live.get(uid), air = !!m && isAir(uid);
    let st = "مش متصل", warn = false;
    if (m) {
      if (m.stale) { st = "الاتصال ضعيف"; warn = true; }
      else if (s.muted) { st = "مكتوم"; warn = true; }
      else if (!m.playing) { st = "مش سامع"; warn = true; }
      else if (m.camErr) { st = "الكاميرا واقفة"; warn = true; }
      else if (m.cam && !m.obs) st = "مش على OBS";
      else st = "سامعك";
      if (m.okUntil > Date.now()) { st = "تمام"; c.li.dataset.ok = "1"; } else delete c.li.dataset.ok;
    }
    c.li.className = "cam" + (M.sel.has(uid) ? " sel" : "") + (M.pvw === uid && !air ? " pvw" : "") + (air ? " air" : "") + (m ? "" : " gone");
    c.pick.setAttribute("aria-pressed", String(M.sel.has(uid)));
    c.pick.setAttribute("aria-label", `كاميرا ${s.num} ${s.name}، ${st}`);
    c.n.textContent = s.num; c.name.textContent = s.name; c.st.textContent = st; c.st.className = warn ? "warn" : "";
    c.meta.replaceChildren();
    if (m) {
      if (m.obs && m.res) c.meta.append(el("span", "", m.res));
      if (typeof m.bat === "number") c.meta.append(el("span", m.bat <= 20 && !m.chg ? "low" : "", m.bat + "%"));
      if (m.cell) c.meta.append(el("span", "", "4G"));
      const bars = el("span", "bars"), lvl = m.stale ? 0 : m.rtt < 120 ? 3 : m.rtt < 350 ? 2 : 1;
      for (let k = 0; k < 3; k++) bars.append(el("u", k < lvl ? "f" : ""));
      c.meta.append(bars);
    }
    const auto = !progUp() && !!m && m.obs && m.obsAir !== null;   // OBS بيقولنا لوحده
    c.lamp.disabled = auto || !m;
    c.lamp.textContent = air ? "على الهوا" : auto ? "مش على الهوا" : "حوّلها لايف";
  });
  $("m-empty").hidden = ids.length > 0;
  renderSources();
  if (M.on) { paintMonitors(); renderMixer(); }
  paintTarget();
}
function goLive(uid, mix = 0) {
  if (M.air === uid && progUp()) return;              // مايطفيش اللايف بدوسة غلط
  const was = M.air;
  if (progUp()) M.pvw = was && was !== uid ? was : M.pvw === uid ? null : M.pvw; // اللي نزل من الهوا يرجع للمعاينة
  setAir(M.air === uid ? null : uid, mix);
  lastLine(progUp() ? `${label(uid)} على الهوا` : "شاشة المين مش مفتوحة في OBS. خد اللينك من زرار OBS", !progUp());
}
function setAir(uid, mix = 0) {
  M.air = uid; store.set("main", uid); autoTag();
  if (progUp()) P.conn.send({ t: "main", uid, mix });
  for (const m of M.live.values()) ping(m);
  const m = uid && M.live.get(uid);
  if (m && !m.cam && !isMuted(uid)) tone(M.ctx, m.dest, [[1320, .09], [0, .04], [1320, .09]]);
  renderCams();
}
const camNames = list => "كاميرا " + list.map(u => members[u].num).sort((a, b) => a - b).join(" و");
function targetText() { const s = [...M.sel].filter(u => members[u]); return s.length ? camNames(s) : "كل الكاميرات"; }
function paintTarget() {
  for (const u of M.sel) if (!members[u]) M.sel.delete(u);
  $("m-target").textContent = "الأوامر رايحة ل" + targetText();
  $("t-all").hidden = !M.sel.size; $("t-edit").hidden = M.sel.size !== 1;
  if (M.on) paintTalk();
}
function targetChanged() { route(); for (const m of M.live.values()) ping(m); renderCams(); }
$("t-all").onclick = () => { M.sel.clear(); targetChanged(); };
$("t-edit").onclick = () => editMember([...M.sel][0]);

/* لوحة الجرافيك */
function autoTag() { // تلقائي: الفيديو المسجل = غير مباشر، وأي حاجة تانية = مباشر
  const t = G.tagMode === "auto" ? (M.air === "s-video" ? "off" : "live") : G.tagMode === "none" ? "" : G.tagMode;
  if (t !== G.tag) { G.tag = t; sendGfx(); }
}
$("g-tag").onchange = e => { G.tagMode = e.target.value; G.tag = "?"; autoTag(); };
$("g-clock").onclick = () => { G.clock = !G.clock; sendGfx(); };
let barT = null;
const barNow = on => ({ on, label: $("g-barlabel").value.trim(), text: $("g-bartext").value.trim(), move: $("g-barmove").value === "1", size: $("g-barsize").value });
$("g-bar").onclick = () => { const on = !(G.bar && G.bar.on); if (on && !$("g-bartext").value.trim()) { $("g-bartext").focus(); return; } G.bar = barNow(on); sendGfx(); };
["g-barlabel", "g-bartext", "g-barmove", "g-barsize"].forEach(i => { $(i).onchange = () => { G.bar = barNow(!!(G.bar && G.bar.on)); sendGfx(); }; });
function sendGfx() {
  store.set("gfx", G);
  if (progUp()) P.conn.send({ t: "gfx", g: G });
  drawGfx($("pgm-gfx"), G); paintGfx();
}
const gKey = (text, on, fn) => { const b = el("button", "key gkey", text); b.setAttribute("aria-pressed", String(!!on)); b.onclick = fn; return b; };
const gDel = (label, fn) => { const b = el("button", "key only"); b.innerHTML = icon("trash-2"); b.setAttribute("aria-label", label); b.onclick = fn; return b; };
function paintGfx() {
  $("g-people").replaceChildren(...people.map(p => {
    const li = el("li"), on = G.lt && G.lt.n === p.n && G.lt.t === p.t, b = gKey(p.n, on, () => { G.lt = on ? null : { n: p.n, t: p.t }; sendGfx(); });
    if (p.t) b.append(el("small", "", p.t));
    li.append(b, gDel("امسح " + p.n, () => { people = people.filter(x => x !== p); store.set("people", people); if (on) G.lt = null; sendGfx(); }));
    return li;
  }));
  $("g-slates").replaceChildren(...slates.map((c, i) => {
    const li = el("li"), on = G.card && G.card.i === i, inp = el("input"), min = el("input"), b = gKey(on ? "شيلها" : "اعرضها", on, () => { G.card = on ? null : { i, text: c.text, until: c.min ? Date.now() + c.min * 60000 : 0 }; sendGfx(); });
    inp.value = c.text; inp.maxLength = 40; inp.setAttribute("aria-label", "نص الشاشة");
    min.type = "number"; min.min = 0; min.max = 180; min.value = c.min; min.setAttribute("aria-label", "عداد بالدقايق");
    inp.onchange = () => { c.text = inp.value.trim() || c.text; store.set("slates", slates); if (on) { G.card.text = c.text; sendGfx(); } };
    min.onchange = () => { c.min = Math.max(0, Math.min(180, Math.floor(+min.value) || 0)); store.set("slates", slates); if (on) { G.card.until = c.min ? Date.now() + c.min * 60000 : 0; sendGfx(); } };
    li.append(inp, min, b);
    return li;
  }));
  for (const [id, src, on, what] of [["g-logo", G.logo, G.logoOn, "لوجو الكنيسة"], ["g-logo2", G.logo2, G.logo2On, "صورة المناسبة"], ["g-logo3", G.logo3, G.logo3On, "صورة الشفيعة"]]) {
    $(id).disabled = !src; $(id).setAttribute("aria-pressed", String(!!(on && src))); $(id).textContent = (on && src ? "شيل " : "اعرض ") + what;
  }
  $("g-occon").setAttribute("aria-pressed", String(!!(G.occOn && G.occ))); $("g-occon").textContent = G.occOn && G.occ ? "شيل الاسم" : "اعرض الاسم";
  if (document.activeElement !== $("g-occ")) $("g-occ").value = G.occ;
  $("g-size").value = G.logoSize; $("g-color").value = G.color;
  $("m-black").setAttribute("aria-pressed", String(G.black));
  $("g-tag").value = G.tagMode; $("g-clock").setAttribute("aria-pressed", String(!!G.clock)); $("g-clock").textContent = G.clock ? "شيل الساعة" : "اعرض الساعة";
  const b = G.bar || { on: false, label: "", text: "", move: true };
  if (document.activeElement !== $("g-bartext")) $("g-bartext").value = b.text; if (document.activeElement !== $("g-barlabel")) $("g-barlabel").value = b.label; $("g-barmove").value = b.move ? "1" : "0"; $("g-barsize").value = b.size === "l" ? "l" : "m";
  $("g-bar").setAttribute("aria-pressed", String(b.on)); $("g-bar").textContent = b.on ? "شيل الشريط" : "اعرض الشريط";
}
for (const i of ["g-barlabel", "g-bartext"]) $(i).oninput = () => { if (G.bar && G.bar.on) { clearTimeout(barT); barT = setTimeout(() => { G.bar = barNow(true); sendGfx(); }, 700); } };
$("g-form").onsubmit = e => {
  e.preventDefault();
  const n = $("g-name").value.trim(), t = $("g-title").value.trim();
  if (!n) return;
  people.push({ n, t }); store.set("people", people); $("g-name").value = $("g-title").value = ""; paintGfx();
};
$("g-logo").onclick = () => { G.logoOn = !G.logoOn; sendGfx(); };
$("g-logo2").onclick = () => { G.logo2On = !G.logo2On; sendGfx(); };
$("g-logo3").onclick = () => { G.logo3On = !G.logo3On; sendGfx(); };
$("g-occon").onclick = () => { G.occ = $("g-occ").value.trim(); if (!G.occ) return $("g-occ").focus(); G.occOn = !G.occOn; sendGfx(); };
$("g-occ").onchange = () => { G.occ = $("g-occ").value.trim(); sendGfx(); };
$("g-size").oninput = e => { G.logoSize = +e.target.value; sendGfx(); };
$("g-color").oninput = e => { G.color = e.target.value; sendGfx(); };
$("m-black").onclick = () => { G.black = !G.black; sendGfx(); };
for (const [id, key] of [["g-file", "logo"], ["g-file2", "logo2"], ["g-file3", "logo3"]]) $(id).onchange = async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    const url = URL.createObjectURL(f), im = new Image(); im.src = url; await im.decode();
    const k = Math.min(1, 640 / Math.max(im.width || 480, im.height || 480)), cv = document.createElement("canvas");
    cv.width = Math.max(1, (im.width || 480) * k); cv.height = Math.max(1, (im.height || 480) * k);
    cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
    G[key] = cv.toDataURL("image/webp", .92); G[key + "On"] = true; $("g-msg").textContent = ""; sendGfx();
  } catch { $("g-msg").textContent = "الصورة دي مافتحتش. جرّب PNG أو JPG."; }
};
$("take-cut").onclick = () => take(0);
$("take-mix").onclick = () => take(+$("mix-ms").value);
$("mix-ms").onchange = e => store.set("mix", e.target.value);
document.querySelectorAll("[data-tab]").forEach(b => { b.onclick = () => {
  document.querySelectorAll("[data-tab]").forEach(x => { x.setAttribute("aria-selected", String(x === b)); $(x.dataset.tab).hidden = x !== b; });
  if (M.on) { paintSrcTab(); listInputs().catch(() => {}); }
}; });
function paintClock() {
  if (!M.on) return;
  const live = typeof P.live === "number" && P.live > 0, c = $("m-live");
  c.hidden = !progUp(); c.classList.toggle("on", live);
  c.textContent = live ? "لايف " + mmss(Date.now() - P.live) : P.live === 0 ? "OBS لسه مابدأش البث" : "OBS متصل";
}
setInterval(paintClock, 1000);

/* الأوامر */
function renderCues() {
  $("cue-grid").replaceChildren(...cues.map(c => { const b = el("button", "key", c.text); b.onclick = () => { fire(c); b.classList.add("on"); setTimeout(() => b.classList.remove("on"), 350); }; return b; }));
  $("rec-note").hidden = cues.some(c => clips.has(c.id));
}
let lastTimer = null;
function lastLine(text, warn) { $("m-last").textContent = text; $("m-last").classList.toggle("warn", !!warn); }
function fire(c) {
  const to = targets();
  if (!to.length) return lastLine(M.live.size ? "الكاميرا المختارة مش متصلة أو مكتومة" : "مفيش كاميرات متصلة", true);
  const id = randomCode(8), clip = clips.get(c.id);
  for (const m of to) {
    send(m, { t: "cue", id, text: c.text, say: !clip });
    const at = tone(M.ctx, m.dest, [[1050, .08], [0, .03]]);
    if (clip) { const s = M.ctx.createBufferSource(); s.buffer = clip; s.connect(m.dest); s.start(at); }
  }
  const w = { text: c.text, uids: to.map(m => m.uid), got: new Set() };
  M.waits.clear(); M.waits.set(id, w);
  lastLine(`«${c.text}» بيتبعت…`);
  clearTimeout(lastTimer);
  lastTimer = setTimeout(() => {
    const miss = w.uids.filter(u => members[u] && !w.got.has(u));
    if (miss.length) lastLine(`«${c.text}» ماوصلش ل${camNames(miss)}`, true);
  }, 2500);
}
function gotAck(id, uid) {
  const w = M.waits.get(id);
  if (!w) return;
  w.got.add(uid);
  if (w.uids.every(u => w.got.has(u))) lastLine(`«${w.text}» وصل ${w.uids.length > 1 && !M.sel.size ? "للكل" : "ل" + camNames(w.uids.filter(u => members[u]))}`);
}

/* تسجيل وتعديل الأوامر */
let rec = null;
function cueList() {
  $("cue-list").replaceChildren(...cues.map(c => {
    const li = el("li"), inp = el("input"), r = el("button", "key only rec" + (clips.has(c.id) ? " has" : "")), p = el("button", "key only"), x = el("button", "key only");
    inp.value = c.text; inp.maxLength = 28; inp.setAttribute("aria-label", "نص الأمر");
    inp.onchange = () => { c.text = inp.value.trim() || c.text; inp.value = c.text; saveCues(); };
    r.innerHTML = icon("mic"); r.setAttribute("aria-label", "سجّل " + c.text); r.onclick = () => record(c, r);
    p.innerHTML = icon("play"); p.setAttribute("aria-label", "اسمع " + c.text); p.disabled = !clips.has(c.id); if (p.disabled) p.style.opacity = .4;
    p.onclick = () => { const s = M.ctx.createBufferSource(); s.buffer = clips.get(c.id); s.connect(M.ctx.destination); s.start(); };
    x.innerHTML = icon("trash-2"); x.setAttribute("aria-label", "امسح " + c.text);
    x.onclick = () => { cues = cues.filter(k => k !== c); clips.delete(c.id); db.run("readwrite", s => s.delete(c.id)).catch(() => {}); saveCues(); cueList(); };
    li.append(inp, r, p, x);
    return li;
  }));
}
const saveCues = () => { store.set("cues", cues); renderCues(); };
function record(c, btn) {
  if (rec) { const same = rec.c === c; rec.mr.stop(); if (same) return; return; }
  $("cue-err").textContent = "";
  stopTalk();
  if (!M.stream) { $("cue-err").textContent = "مفيش مايك شغال على الجهاز ده."; return; }
  M.stream.getAudioTracks()[0].enabled = true;
  const mr = new MediaRecorder(M.stream), parts = [];
  rec = { c, mr };
  mr.ondataavailable = e => parts.push(e.data);
  mr.onstop = async () => {
    clearTimeout(rec.timer); rec = null;
    if (!M.talking) M.stream.getAudioTracks()[0].enabled = false;
    const blob = new Blob(parts, { type: mr.mimeType });
    try { clips.set(c.id, await toClip(blob)); await db.run("readwrite", s => s.put(blob, c.id)); }
    catch { $("cue-err").textContent = clips.has(c.id) ? "" : "التسجيل طلع فاضي، قرّب من الميكروفون وجرّب تاني."; }
    renderCues(); cueList();
  };
  rec.timer = setTimeout(() => mr.state === "recording" && mr.stop(), 6000);
  mr.start();
  btn.className = "key only rec on"; btn.innerHTML = icon("square");
}
const openCues = () => { document.querySelectorAll("dialog[open]").forEach(d => d.close()); cueList(); $("d-cues").showModal(); };
$("rec-note").onclick = $("s-cues").onclick = openCues;
$("d-cues").addEventListener("close", () => { if (rec) rec.mr.stop(); });
$("cue-add").onclick = () => { cues.push({ id: randomCode(8), text: "أمر جديد" }); saveCues(); cueList(); const i = $("cue-list").lastElementChild.querySelector("input"); i.focus(); i.select(); };

/* تعديل كاميرا */
let editing = null;
function editMember(uid) {
  editing = uid;
  const s = members[uid], m = M.live.get(uid);
  $("mb-num").value = s.num; $("mb-name").value = s.name; $("mb-mute").checked = s.muted;
  $("mb-vol").value = m ? m.vol : 100; $("mb-vol").disabled = !m;
  $("mb-qwrap").hidden = !m || !m.cam; if (m && m.q) $("mb-q").value = m.q;
  $("d-member").showModal();
}
$("mb-form").onsubmit = e => {
  e.preventDefault();
  const s = members[editing], m = M.live.get(editing), num = Math.floor(+$("mb-num").value), name = $("mb-name").value.trim();
  if (!s) return $("d-member").close();
  const other = Object.keys(members).find(u => u !== editing && members[u].num === num);
  if (other) members[other].num = s.num;             // تبديل الأرقام
  s.num = num; s.muted = $("mb-mute").checked;
  if (name !== s.name) { s.name = name; s.byMaster = true; if (m) send(m, { t: "name", name }); }
  if (m) { m.vol = +$("mb-vol").value; send(m, { t: "vol", v: m.vol }); if (m.cam && $("mb-q").value !== String(m.q)) send(m, { t: "quality", q: +$("mb-q").value }); }
  store.set("members", members);
  $("d-member").close(); targetChanged();
};
$("mb-turn").onclick = () => { const m = M.live.get(editing); if (m) send(m, { t: "turn" }); };
$("mb-del").onclick = () => {
  const m = M.live.get(editing);
  if (m) { send(m, { t: "bye" }); M.live.delete(editing); setTimeout(() => dropMember(m), 400); }
  delete members[editing]; M.sel.delete(editing); if (M.pvw === editing) M.pvw = null; if (M.air === editing) setAir(null);
  store.set("members", members); $("d-member").close(); renderCams();
};

/* زرار الكلام */
function startTalk() {
  if (!M.on || M.talking || rec) return;
  if (!M.stream) {
    openMic().then(() => lastLine("المايك اشتغل، دوس واتكلم")).catch(e => lastLine(e.name === "NotAllowedError" ? "المايك مرفوض. اسمح بيه من علامة القفل جنب اللينك" : "مفيش مايك متوصل بالجهاز", true));
    return;
  }
  if (!targets().length) return lastLine(M.live.size ? "الكاميرا المختارة مش متصلة أو مكتومة" : "مفيش كاميرات متصلة", true);
  M.talking = true; M.ctx.resume(); route();
  M.stream.getAudioTracks()[0].enabled = true;
  if (store.get("beep", true)) for (const m of targets()) tone(M.ctx, m.dest, [[1500, .06]], .15);
  M.gate.gain.setTargetAtTime(1, M.ctx.currentTime, .005);
  for (const m of M.live.values()) ping(m);
  paintTalk(); meterLoop();
}
function stopTalk() {
  if (!M.talking) return;
  M.talking = false;
  M.gate.gain.setTargetAtTime(0, M.ctx.currentTime, .01);
  setTimeout(() => { if (!M.talking && !rec) M.stream.getAudioTracks()[0].enabled = false; }, 80);
  for (const m of M.live.values()) ping(m);
  paintTalk();
}
function paintTalk() {
  guardTalk();
  $("ptt").setAttribute("aria-pressed", String(M.talking));
  $("ptt-label").textContent = (M.talking ? "بتكلم " : "اتكلم مع ") + targetText();
  if (!M.talking) $("ptt-meter").style.transform = "scaleX(0)";
}
function meterLoop() {
  if (!M.talking) return;
  const buf = new Uint8Array(M.meter.fftSize);
  M.meter.getByteTimeDomainData(buf);
  let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
  $("ptt-meter").style.transform = `scaleX(${Math.min(1, peak / 80).toFixed(2)})`;
  requestAnimationFrame(meterLoop);
}
const ptt = $("ptt"), release = () => { if (!M.lock) stopTalk(); };
ptt.addEventListener("pointerdown", e => {
  if (e.button) return;
  e.preventDefault();
  if (M.lock) return M.talking ? stopTalk() : startTalk();
  try { ptt.setPointerCapture(e.pointerId); } catch { /* عادي */ }
  startTalk();
});
["pointerup", "pointercancel", "lostpointercapture"].forEach(n => ptt.addEventListener(n, release));
ptt.addEventListener("contextmenu", e => e.preventDefault());
window.addEventListener("blur", release);
$("m-lock").onclick = () => { M.lock = !M.lock; $("m-lock").setAttribute("aria-pressed", String(M.lock)); if (!M.lock) stopTalk(); };
// من اللاب: المسطرة للكلام، والأرقام لاختيار الكاميرا، والصفر للكل
const typing = () => document.querySelector("dialog[open]") || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
document.addEventListener("keydown", e => {
  if (!M.on || typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === "Space") { e.preventDefault(); if (!e.repeat) M.lock && M.talking ? stopTalk() : startTalk(); return; }
  if (/^Page(Up|Down)$/.test(e.code) && DOC.pages.length) { e.preventDefault(); return showPage(DOC.n + (e.code === "PageDown" ? 1 : -1)); } // ريموت العرض
  if (e.code === "Enter" && !e.repeat && !/BUTTON|SUMMARY|A/.test(document.activeElement.tagName)) { e.preventDefault(); return take(+$("mix-ms").value); }
  if (e.repeat || !/^(Digit|Numpad)\d$/.test(e.code)) return;
  const n = +e.code.slice(-1), uid = Object.keys(members).find(u => members[u].num === n);
  if (e.shiftKey) { if (uid && M.live.has(uid)) goLive(uid); return; }
  if (n === 0) M.sel.clear(); else if (!uid) return; else return choose(uid);
  targetChanged();
});
document.addEventListener("keyup", e => { if (e.code === "Space" && M.on && !typing()) { e.preventDefault(); release(); } });

/* الدعوة و OBS والإعدادات */
const baseUrl = () => location.href.split(/[?#]/)[0];
const inviteUrl = () => ROOT + "camera/#r=" + M.room + packRelay();
async function copy(text, btn) {
  const was = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = "اتنسخ"; setTimeout(() => { btn.textContent = was; }, 1500); }
  catch { prompt("انسخ اللينك:", text); }
}
$("m-invite").onclick = $("m-invite2").onclick = () => {
  const q = qrcode(0, relay ? "L" : "M"); q.addData(inviteUrl()); q.make();
  $("qr").innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $("i-code").textContent = M.room;
  $("i-share").textContent = navigator.share ? "ابعت اللينك" : "انسخ اللينك";
  $("d-invite").showModal();
};
$("i-share").onclick = async () => {
  const url = inviteUrl();
  if (!navigator.share) return copy(url, $("i-share"));
  try { await navigator.share({ title: "ميديا توكي", text: "افتح اللينك ودوس «شغّل الكاميرا»", url }); } catch { /* قفل المشاركة */ }
};
$("obs-main").onclick = () => copy(`${ROOT}#obs=${M.room}&cam=main${packRelay()}`, $("obs-main"));
$("m-obs").onclick = () => {
  const by = {}; for (const u in members) by[members[u].num] = u;
  const nums = [...new Set([1, 2, 3, 4, ...Object.keys(by).map(Number)])].sort((a, b) => a - b);
  $("obs-list").replaceChildren(...nums.map(n => {
    const m = by[n] && M.live.get(by[n]), li = el("li"), b = el("button", "key", "انسخ اللينك");
    b.onclick = () => copy(`${ROOT}#obs=${M.room}&cam=${n}${packRelay()}`, b);
    li.append(el("b", "", n), el("span", m && m.obs ? "ok" : "", m && m.obs ? "شغالة على OBS " + (m.res || "") : (by[n] && members[by[n]].name) || ""), b);
    return li;
  }));
  $("obs-main-st").textContent = progUp() ? "مفتوحة في OBS" : "لسه مش مفتوحة في OBS"; $("obs-main-st").className = progUp() ? "ok" : "";
  $("d-obs").showModal();
};
$("m-settings").onclick = async () => {
  $("s-beep").checked = store.get("beep", true); $("s-key").value = M.key; $("s-relaymsg").textContent = relay ? "الريلاي شغال." : ""; $("s-relay").value = ""; $("s-err").textContent = "";
  const cur = M.stream ? M.stream.getAudioTracks()[0].getSettings().deviceId : "";
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput");
  $("s-mic").replaceChildren(...mics.map((d, i) => new Option(d.label || "ميكروفون " + (i + 1), d.deviceId, false, d.deviceId === cur)));
  $("d-settings").showModal();
};
$("s-beep").onchange = e => store.set("beep", e.target.checked);
$("s-mic").onchange = async e => { store.set("mic", e.target.value); try { await openMic(); } catch { $("s-err").textContent = "الميكروفون ده مش شغال، اختار غيره."; } };
$("s-savekey").onclick = async () => {
  const k = cleanCode($("s-key").value);
  if (!validCode(k, 16)) { $("s-err").textContent = "المفتاح 16 حرف ورقم. انسخه تاني من الجهاز الأول."; return; }
  if (k !== M.key) { stopTalk(); M.live.forEach(dropMember); store.set("key", M.key = k); M.room = await roomFromKey(k); connectMaster(); renderCams(); }
  $("d-settings").close();
};
$("s-relaysave").onclick = () => {
  const text = $("s-relay").value.trim(), next = text ? parseRelay(text) : null;
  if (text && !next) { $("s-relaymsg").textContent = "النص ناقص. لازم يكون فيه turn: و username و credential."; return; }
  relay = next; store.set("relay", relay);
  stopTalk(); M.live.forEach(dropMember); P.conn = null; connectMaster(); renderCams();
  $("s-relaymsg").textContent = relay ? "اتحفظ. ابعت لينك «ضيف مصور» من جديد، وغيّر لينك المين في OBS." : "اتشال الريلاي.";
};
$("s-exit").onclick = () => {
  for (const m of M.live.values()) send(m, { t: "end" });
  M.on = false;
  setTimeout(() => location.replace(baseUrl()), 300);
};

/* ============================== المصور ============================== */
const L = { nxt: false, mon: false, cueId: "", miss: 0, on: false, room: "", uid: "", num: 0, cam: false, peer: null, conn: null, call: null, ctx: null, talking: false, air: false, ended: false, paused: false, seen: 0, since: 0, downAt: 0, alarms: 0, wasUp: false, vol: 100 };
const V = { why: "", peer: null, stream: null, facing: "environment", since: 0, err: false, opening: false };
// main = شاشة المين اللي المخرج بيبدّل عليها، cam = لينك الكاميرا دي لوحدها في OBS (اختياري)
const mkLink = key => ({ key, conn: null, call: null, since: 0, badAt: 0, air: null, busy: false, res: "" });
const LINKS = [mkLink("main"), mkLink("cam")];
const onCell = () => !!navigator.connection && navigator.connection.type === "cellular";
const quality = () => store.get("quality", onCell() ? 720 : 1080);
const remote = $("remote"), keep = $("keep");
let battery = null;

// صوت شبه صامت شغال دايماً: الموبايل يعتبر الصفحة مشغل صوت ومايقفلهاش في الخلفية
function quietWav() {
  const rate = 8000, n = rate * 20, dv = new DataView(new ArrayBuffer(44 + n * 2)), str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, "data"); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(6 * Math.sin(2 * Math.PI * 40 * i / rate)), true);
  return URL.createObjectURL(new Blob([dv.buffer], { type: "audio/wav" }));
}
const localTone = notes => { if (L.ctx && !L.paused) { L.ctx.resume(); tone(L.ctx, L.ctx.destination, notes, .3 * L.vol / 100); } };
function setVolume(v) {
  L.vol = Math.max(0, Math.min(100, Math.round(+v || 0)));
  remote.volume = L.vol / 100; $("l-vol").value = L.vol; store.set("vol", L.vol);
}

async function startShooter(cam) { // لازم من دوسة عشان المتصفح يسمح بالصوت
  $("l-err").textContent = "";
  store.set("name", $("l-name").value.trim());
  if (!L.ctx) {
    if (navigator.audioSession) { try { navigator.audioSession.type = "playback"; } catch { /* قديم */ } }
    L.ctx = new (window.AudioContext || window.webkitAudioContext)();
    keep.src = quietWav();
  }
  L.ctx.resume(); keep.play().catch(() => {});
  if (cam) {
    goWide();
    if (!navigator.mediaDevices) { $("l-err").textContent = "الكاميرا محتاجة الصفحة تتفتح بلينك https."; return; }
    $("l-gocam").disabled = true; $("l-gocam").textContent = "بيفتح الكاميرا…";
    await Promise.race([openCamera().catch(() => {}), new Promise(ok => setTimeout(ok, 8000))]);
    $("l-gocam").disabled = false; $("l-gocam").textContent = "شغّل الكاميرا";
  }
  L.on = true; L.cam = cam; L.num = store.get("num", 0);
  setVolume(store.get("vol", 100));
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: "أوامر المخرج شغالة", artist: "ميديا توكي", artwork: [{ src: ROOT + "icons/camera-512.png", sizes: "512x512", type: "image/png" }] });
    navigator.mediaSession.setActionHandler("play", resumeAudio);
    navigator.mediaSession.setActionHandler("pause", () => { L.paused = true; keep.pause(); remote.pause(); paintShooter(); pong(); });
  }
  if (navigator.getBattery) navigator.getBattery().then(b => { battery = b; }).catch(() => {});
  store.set("room", L.room);
  $("v-listen").classList.toggle("cam", cam); $("l-flip").hidden = !cam; $("cam-tools").hidden = !cam;
  show("v-listen");
  keepScreenOn(); stayAlive();
  every(2000, shooterTick); if (cam) every(160, sendThumb);
  connectShooter(); if (cam) connectVideo();
}
function resumeAudio() {
  L.paused = false; L.ctx.resume(); keep.play().catch(() => {});
  if (remote.srcObject) remote.play().catch(() => {}).finally(() => { paintShooter(); pong(); });
  paintShooter();
}
const audioOk = () => !L.paused && !keep.paused && !!remote.srcObject && !remote.paused;
const linkUp = () => !!(L.conn && L.conn.open) && pcState(L.call) === "connected";
const linkAir = () => { const a = LINKS.filter(k => linkOk(k) && k.air !== null).map(k => k.air); return a.length ? a.includes(true) : null; };
const linkRes = () => (LINKS.find(k => linkOk(k) && k.res) || { res: "" }).res;
const onAir = () => (linkAir() !== null ? linkAir() : L.air);
function pong(ts) {
  if (L.conn && L.conn.open) L.conn.send({ t: "pong", ts, playing: audioOk(), vol: L.vol, bat: battery ? Math.round(battery.level * 100) : null, chg: battery ? battery.charging : false,
    cam: L.cam, obs: obsUp(), air: linkAir(), res: linkRes(), q: quality(), camErr: L.cam && V.err, cell: onCell(), mic: !!(V.stream && V.stream.getAudioTracks().length) });
}

function connectShooter() {
  if (L.peer) { const p = L.peer; L.peer = null; p.destroy(); }
  L.conn = L.call = null; L.talking = false; L.since = Date.now();
  const peer = L.peer = new Peer(peerOpts());
  peer.on("open", () => { if (L.peer === peer && !(L.conn && L.conn.open)) dial(); });
  peer.on("call", call => {
    if (L.peer !== peer || call.peer !== masterId(L.room)) return call.close();
    L.call = call;
    call.on("stream", s => { remote.srcObject = s; remote.volume = L.vol / 100; if (!L.paused) remote.play().catch(() => {}).finally(() => { paintShooter(); pong(); }); });
    call.answer();                                   // مفيش صوت راجع للمخرج
    call.peerConnection.addEventListener("connectionstatechange", () => { paintShooter(); pong(); });
  });
  autoReconnect(peer, () => L.peer === peer);
  peer.on("error", e => { if (L.peer === peer && e.type === "peer-unavailable") L.miss = Date.now(); paintShooter(); });
  paintShooter();
}
function dial() {
  L.since = Date.now();
  const conn = L.conn = L.peer.connect(masterId(L.room), { reliable: true, metadata: { uid: L.uid, name: store.get("name", ""), num: L.num, cam: L.cam } });
  conn.on("open", () => { L.seen = Date.now(); L.ended = false; L.miss = 0; paintShooter(); });
  conn.on("data", d => {
    if (L.conn !== conn || !d) return;
    L.seen = Date.now();
    if (d.t === "ping") {
      L.talking = !!d.talking; L.air = !!d.air; L.nxt = !!d.nxt; L.mon = !!d.mon;
      if (d.num && d.num !== L.num) { L.num = d.num; store.set("num", d.num); if (L.cam) dialLink(LINKS[1]); }
      pong(d.ts);
    } else if (d.t === "cue") { conn.send({ t: "ack", id: d.id }); L.cueId = d.id; showCue(String(d.text).slice(0, 40), d.say); }
    else if (d.t === "vol") { setVolume(d.v); pong(); }
    else if (d.t === "name") store.set("name", String(d.name).slice(0, 24));
    else if (d.t === "quality") changeCamera({ quality: d.q });
    else if (d.t === "mic") { store.set("phoneMic", !!d.on); changeCamera({ mic: true }); }
    else if (d.t === "turn") { R.manual = (R.manual + 90) % 360; sendRot(); }
    else if (d.t === "end") L.ended = true;
    else if (d.t === "bye") return leave();
    paintShooter();
  });
  conn.on("close", () => { if (L.conn === conn) { L.conn = null; L.talking = false; L.since = Date.now() - 5000; paintShooter(); } });
}
let cueTimer = null;
function showCue(text, say) {
  $("l-cue").textContent = text; $("l-cue").hidden = $("l-ok").hidden = false;
  clearTimeout(cueTimer); cueTimer = setTimeout(() => { $("l-cue").hidden = $("l-ok").hidden = true; }, 8000);
  const li = el("li", "", text); li.append(el("time", "", new Date().toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" })));
  $("l-log").prepend(li); while ($("l-log").children.length > 4) $("l-log").lastChild.remove();
  if (say && !L.paused && window.speechSynthesis) { // المخرج ماسجلش الأمر: الموبايل يقراه لو عنده صوت عربي
    const v = speechSynthesis.getVoices().find(x => /^ar/i.test(x.lang));
    if (v) { const u = new SpeechSynthesisUtterance(text); u.voice = v; u.lang = v.lang; u.volume = L.vol / 100; setTimeout(() => speechSynthesis.speak(u), 150); }
  }
}
const answered = () => { const pc = L.conn && L.conn.peerConnection; return !!(pc && pc.remoteDescription); }; // المخرج رد علينا
function whyDown() {
  const room = "الغرفة " + L.room;
  if (L.ended) return ["المخرج قفل الغرفة", "هيتصل لوحده لما يفتحها"];
  if (!L.peer || !L.peer.open) return ["بيتصل…", "لو طوّل، راجع النت على الموبايل"];
  if (answered()) return Date.now() - L.since > 6000 ? ["الشبكة مانعة الاتصال", "المخرج موجود. ادخل على نفس الواي فاي بتاعه، أو المخرج يضيف سيرفر ريلاي"] : ["لقينا المخرج", "بيتصل بيه…"];
  if (L.miss) return ["غرفة المخرج مش مفتوحة", room + "، قارنها بالكود اللي عند المخرج"];
  return ["بيدوّر على المخرج", room];
}
function paintShooter() {
  if (!L.on) return;
  const up = linkUp(), box = $("v-listen").classList, air = onAir() && (up || linkAir() !== null), talk = up && L.talking;
  box.toggle("air", air); box.toggle("talk", talk); box.toggle("lost", !up); box.toggle("next", up && L.nxt && !air);
  let a = "جاهز", b = "هتسمع أول ما المخرج يتكلم";
  if (L.cam && V.err) { a = V.why === "NotAllowedError" ? "الكاميرا مرفوضة" : "الكاميرا واقفة"; b = V.why === "NotAllowedError" ? "اسمح بيها من علامة القفل جنب اللينك، وافتح الصفحة تاني" : "اقفل DroidCam أو أي برنامج بيستخدمها"; }
  else if (L.paused) { a = "الصوت واقف"; b = "مش هتسمع الأوامر لحد ما ترجّعه"; }
  else if (talk) { a = "المخرج بيتكلم"; b = air ? "إنت على الهوا" : ""; }
  else if (air) { a = "على الهوا"; b = up ? "" : "اتصال المخرج قاطع"; }
  else if (!up) [a, b] = whyDown();
  else if (L.nxt) { a = "إنت اللي بعده"; b = "ثبّت الكادر"; }
  else if (L.cam && pagePortrait() && !(R.phys % 180) && !(R.manual % 180)) b = "لف الموبايل بالعرض عشان الصورة تملى OBS";
  else if (L.cam) b = obsUp() ? "واصل على OBS " + linkRes() : "المخرج شايفك، ومستني OBS يفتح";
  $("l-wide").hidden = !(L.cam && pagePortrait());
  $("l-num").textContent = L.num || ""; $("l-state").textContent = a; $("l-sub").textContent = b;
  $("l-resume").hidden = !(L.paused || (up && !audioOk()));
}
// المراقب: بيرجّع كل حاجة لوحده وينبّه المصور لو الاتصال طوّل
function shooterTick() {
  if (!L.on) return;
  const now = Date.now(), up = linkUp();
  if (!L.paused) {
    if (L.ctx.state !== "running") L.ctx.resume();
    if (keep.paused) keep.play().catch(() => {});
    if (remote.srcObject && remote.paused) remote.play().catch(() => {});
  }
  if (up && now - L.seen < 20000) {
    if (L.alarms) localTone([[660, .12], [0, .04], [990, .18]]);
    L.wasUp = true; L.downAt = 0; L.alarms = 0;
  } else {
    if (!L.downAt) L.downAt = now;
    if (L.wasUp && !L.ended && L.alarms < 3 && now - L.downAt > 8000 + L.alarms * 20000) { L.alarms++; localTone([[440, .18], [0, .08], [440, .18], [0, .08], [330, .35]]); }
    if (now - L.since > (answered() ? 16000 : 9000)) {
      if (L.peer && L.peer.open && !(L.conn && L.conn.open)) { const c = L.conn; L.conn = null; if (c) c.close(); dial(); }
      else connectShooter();
    }
  }
  if (L.cam) videoTick();
  paintShooter();
}
function leave() {
  store.set("room", ""); store.set("num", 0);
  L.on = false;
  for (const p of [L.peer, V.peer]) if (p) p.destroy();
  location.replace(baseUrl());
}

/* ---------- الكاميرا ---------- */
const BITRATE = [[2160, 45e6], [1440, 24e6], [1080, 14e6], [0, 7e6]];
async function openCamera() {
  if (V.opening) return;
  V.opening = true;
  try {
    const h = quality(), wantMic = store.get("phoneMic", false);
    const video = { facingMode: { ideal: V.facing }, width: { ideal: h * 16 / 9 }, height: { ideal: h }, frameRate: { ideal: 30 } };
    if (V.stream) V.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); // أغلب الموبايلات مابتفتحش كاميرتين مع بعض
    // لو الجودة العالية مافتحتش ننزل درجة بدل ما الكاميرا تفضل مقفولة
    const tries = [{ video, audio: wantMic ? { echoCancellation: true, noiseSuppression: false, autoGainControl: true } : false }, { video }, { video: { ...video, width: { ideal: 1280 }, height: { ideal: 720 } } }, { video: true }];
    let s, err;
    for (const c of tries) {
      try { s = await navigator.mediaDevices.getUserMedia(c); if (c !== tries[0] && wantMic) store.set("phoneMic", false); break; }
      catch (e) { err = e; if (e.name === "NotAllowedError" && !c.audio) break; }
    }
    if (!s) throw err;
    V.stream = s; V.err = false; V.why = "";
    const t = s.getVideoTracks()[0];
    t.contentHint = "motion";
    t.onended = () => { V.err = true; };
    $("l-video").srcObject = s; $("l-video").play().catch(() => {});
    const caps = t.getCapabilities ? t.getCapabilities() : {};
    if (caps.focusMode && caps.focusMode.includes("continuous")) t.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    $("l-zoomwrap").hidden = !(caps.zoom && caps.zoom.max > caps.zoom.min);
    if (caps.zoom) { const z = $("l-zoom"); z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 10); z.step = caps.zoom.step || .1; z.value = t.getSettings().zoom || 1; }
  } catch (e) { V.err = true; V.why = e.name; throw e; } finally { V.opening = false; }
}
async function changeCamera(o) {
  if (!L.cam || V.opening) return;
  if (o.quality && [720, 1080, 1440, 2160].includes(+o.quality)) store.set("quality", +o.quality);
  if (o.flip) V.facing = V.facing === "environment" ? "user" : "environment";
  try { await openCamera(); } catch { return paintShooter(); }
  sendRot(true);
  for (const k of LINKS) {
    const senders = k.call && k.call.peerConnection ? k.call.peerConnection.getSenders() : [], vs = senders.find(s => s.track && s.track.kind === "video");
    if (o.mic || !vs) { dialLink(k); continue; }
    try { // تبديل من غير ما الصورة تقطع على OBS
      await vs.replaceTrack(V.stream.getVideoTracks()[0]);
      const as = senders.find(s => s.track && s.track.kind === "audio"); if (as) await as.replaceTrack(V.stream.getAudioTracks()[0] || null);
      tuneSender(vs);
    } catch { dialLink(k); }
  }
}
function tuneSender(s) {
  const st = s.track.getSettings(), h = Math.min(st.width || 1280, st.height || 720), p = s.getParameters();
  if (!p.encodings || !p.encodings.length) return;
  p.encodings[0].maxBitrate = BITRATE.find(b => h >= b[0])[1] * (onCell() ? .5 : 1); p.encodings[0].maxFramerate = 30;
  p.degradationPreference = "balanced";
  s.setParameters(p).catch(() => {});
}
// H264 الأول: الموبايل بيضغطه بالهاردوير، أبرد وأسرع
function preferH264(sdp) {
  const h = [...sdp.matchAll(/a=rtpmap:(\d+) H264\/90000/g)].map(m => m[1]);
  return h.length ? sdp.replace(/(m=video \S+ \S+ )([\d ]+)/, (_, a, l) => a + [...h, ...l.trim().split(" ").filter(x => !h.includes(x))].join(" ")) : sdp;
}
// يسمح بمقاسات لحد 4K ويبدأ بجودة عالية بدل ما تطلع واحدة واحدة
function boost(sdp) {
  const rate = `x-google-start-bitrate=${onCell() ? 2500 : 8000};x-google-max-bitrate=50000`;
  sdp = sdp.replace(/(a=fmtp:\d+ [^\r\n]*profile-level-id=[0-9a-f]{4})[0-9a-f]{2}/gi, (_, x) => x + "34");
  for (const [line, pt] of sdp.matchAll(/a=rtpmap:(\d+) (?:H264|VP8|VP9)\/90000/g)) {
    const f = new RegExp(`(a=fmtp:${pt} [^\\r\\n]+)`);
    sdp = f.test(sdp) ? sdp.replace(f, "$1;" + rate) : sdp.replace(line, line + `\r\na=fmtp:${pt} ${rate}`);
  }
  return sdp;
}
const linkOk = k => !!(k.conn && k.conn.open) && pcState(k.call) === "connected";
const obsUp = () => LINKS.some(linkOk);
function connectVideo() {
  if (V.peer) { const p = V.peer; V.peer = null; p.destroy(); }
  for (const k of LINKS) { k.conn = k.call = null; k.since = Date.now(); }
  V.since = Date.now();
  const peer = V.peer = new Peer(peerOpts());
  peer.on("open", () => { if (V.peer === peer) LINKS.forEach(k => { if (!linkOk(k)) dialLink(k); }); });
  autoReconnect(peer, () => V.peer === peer);
  peer.on("error", () => {});
}
function dropLink(k) { const c = k.conn, l = k.call; k.conn = k.call = null; k.air = null; k.res = ""; k.badAt = 0; if (l) l.close(); if (c) c.close(); }
function dialLink(k) {
  dropLink(k); k.since = Date.now();
  const slot = k.key === "main" ? "main" : L.num;
  if (!slot || !V.stream || !V.peer || !V.peer.open) return;
  const id = slotId(L.room, slot), conn = k.conn = V.peer.connect(id, { reliable: true, metadata: { uid: L.uid } });
  conn.on("data", d => {
    if (k.conn !== conn || !d) return;
    if (d.t === "busy") return dropLink(k);
    if (d.t === "ready") {
      k.since = Date.now();
      const call = k.call = V.peer.call(id, V.stream, { sdpTransform: preferH264 }), pc = call.peerConnection, set = pc.setRemoteDescription.bind(pc);
      pc.setRemoteDescription = d => set({ type: d.type, sdp: boost(d.sdp) }).catch(() => set(d));
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "connected") { if (conn.open) conn.send({ t: "rot", r: rotNow() }); const s = pc.getSenders().find(x => x.track && x.track.kind === "video"); if (s) tuneSender(s); }
        paintShooter(); pong();
      });
    }
    if (d.t === "air") { k.air = typeof d.on === "boolean" ? d.on : null; paintShooter(); pong(); }
  });
  conn.on("close", () => { if (k.conn === conn) { dropLink(k); k.since = Date.now() - 3000; paintShooter(); } });
}
async function videoTick() {
  const now = Date.now(), t = V.stream && V.stream.getVideoTracks()[0];
  if (!document.hidden && !V.opening && (V.err || !t || t.readyState === "ended")) { changeCamera({}); return; }
  if (!V.peer || !V.peer.open) { if (!obsUp() && now - V.since > 12000) connectVideo(); return; }
  for (const k of LINKS) {
    if (linkOk(k)) {
      k.badAt = 0;
      (await k.call.peerConnection.getStats()).forEach(r => { if (r.type === "outbound-rtp" && r.kind === "video" && r.frameHeight) { const h = Math.min(r.frameWidth, r.frameHeight); k.res = h >= 2100 ? "4K" : h + "p"; } });
      continue;
    }
    if (["disconnected", "failed"].includes(pcState(k.call)) && !k.badAt) k.badAt = now;
    if (k.badAt ? now - k.badAt > 4000 : now - k.since > 6000) dialLink(k);
  }
}
/* الموبايل نايم والشاشة واقفة (دوران الشاشة مقفول): نعرف من الحساس ونعدل الصورة عند المخرج و OBS */
const R = { phys: 0, want: 0, since: 0, manual: 0, sent: 0 };
const pagePortrait = () => innerHeight > innerWidth;
function rotNow() {
  let extra = 0;
  if (pagePortrait() && R.phys % 180) extra = R.phys - ((screen.orientation && screen.orientation.angle) || 0);
  if (V.facing === "user") extra = -extra;
  return ((R.manual - extra) % 360 + 360) % 360;
}
function sendRot(force) {
  const r = rotNow();
  if (!force && r === R.sent) return;
  R.sent = r;
  for (const k of LINKS) if (k.conn && k.conn.open) k.conn.send({ t: "rot", r });
  paintShooter();
}
window.addEventListener("devicemotion", e => {
  const a = e.accelerationIncludingGravity;
  if (!L.cam || !a || a.x === null) return;
  const p = Math.abs(a.x) > 6.5 ? (a.x > 0 ? 90 : 270) : Math.abs(a.y) > 6.5 ? (a.y > 0 ? 0 : 180) : null; // متوجه لفوق أو تحت: سيبها زي ما هي
  if (p === null || p === R.phys) { R.want = R.phys; return; }
  if (p !== R.want) { R.want = p; R.since = Date.now(); }
  else if (Date.now() - R.since > 500) { R.phys = p; sendRot(); }
});
window.addEventListener("resize", () => { if (L.on && L.cam) { sendRot(); paintShooter(); } });
async function goWide() { // شاشة كاملة بالعرض حتى لو دوران الشاشة مقفول
  try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: "hide" }); await screen.orientation.lock("landscape"); } catch { /* الموبايل مايسمحش، والصورة بتتعدل من الحساس */ }
}
$("l-wide").onclick = goWide;
$("l-ok").onclick = () => { if (L.conn && L.conn.open) L.conn.send({ t: "ok", id: L.cueId }); $("l-cue").hidden = $("l-ok").hidden = true; };
const thumbCanvas = document.createElement("canvas");
let thumbN = 0, thumbBusy = false;
function sendThumb() { // المعاينة والهوا: صورة أكبر وأسرع. الباقي: صورة صغيرة. 4G: أقل عشان الباقة
  thumbN++;
  const big = L.mon && !onCell();
  if (!big && thumbN % (onCell() ? 8 : 4)) return;
  const v = $("l-video");
  if (thumbBusy || document.hidden || !v.videoWidth || V.err || !linkUp() || L.conn.dataChannel.bufferedAmount > 40000) return;
  const W = big ? 640 : 320, H = W * 9 / 16, r = rotNow(), side = r % 180 !== 0, k = Math.min(W / (side ? v.videoHeight : v.videoWidth), H / (side ? v.videoWidth : v.videoHeight)), w = v.videoWidth * k, h = v.videoHeight * k, g = thumbCanvas.getContext("2d");
  if (thumbCanvas.width !== W) { thumbCanvas.width = W; thumbCanvas.height = H; }
  g.fillRect(0, 0, W, H); g.save(); g.translate(W / 2, H / 2); g.rotate(r * Math.PI / 180); g.drawImage(v, -w / 2, -h / 2, w, h); g.restore();
  thumbBusy = true;
  thumbCanvas.toBlob(async b => { try { if (b && linkUp()) L.conn.send({ t: "thumb", b: await b.arrayBuffer() }); } finally { thumbBusy = false; } }, "image/jpeg", .6);
}

$("l-form").onsubmit = e => { e.preventDefault(); startShooter(true); };
$("l-goaudio").onclick = () => startShooter(false);
$("l-vol").oninput = e => { setVolume(e.target.value); pong(); };
$("l-test").onclick = () => localTone([[880, .2], [0, .03], [1175, .3]]);
$("l-resume").onclick = resumeAudio;
$("l-leave").onclick = leave;
$("l-flip").onclick = () => changeCamera({ flip: true });
$("l-zoom").oninput = e => { const t = V.stream && V.stream.getVideoTracks()[0]; if (t) t.applyConstraints({ advanced: [{ zoom: +e.target.value }] }).catch(() => {}); };
$("l-tools").onclick = () => { $("l-quality").value = quality(); $("l-mic").checked = store.get("phoneMic", false); $("d-tools").showModal(); };
$("l-quality").onchange = e => changeCamera({ quality: e.target.value });
$("l-mic").onchange = e => { store.set("phoneMic", e.target.checked); changeCamera({ mic: true }); };

/* ============================== صفحة OBS ============================== */
const O = { peer: null, conn: null, call: null, uid: "", air: null, badAt: 0 };
function startObs(room, n) {
  document.body.classList.add("obs");
  show("v-obs");
  const video = $("v-obs"), inObs = !!window.obsstudio;
  const hint = t => { $("obs-hint").textContent = t; $("obs-hint").hidden = inObs || !t; }; // جوه OBS مايظهرش أي كلام على الهوا
  const clear = () => { const c = O.conn, k = O.call; O.conn = O.call = null; O.uid = ""; O.badAt = 0; video.srcObject = null; hint(`كاميرا ${n}: مستني الموبايل`); if (k) k.close(); if (c) c.close(); };
  const tell = () => { if (O.conn && O.conn.open) O.conn.send({ t: "air", on: O.air }); };
  window.addEventListener("obsSourceActiveChanged", e => { O.air = !!(e.detail && e.detail.active); tell(); });

  const open = () => {
    const peer = O.peer = new Peer(slotId(room, n), peerOpts({ token: "obs" + n }));
    peer.on("connection", conn => {
      const uid = String((conn.metadata || {}).uid || "");
      conn.on("open", () => {
        if (O.conn && O.uid !== uid && pcState(O.call) === "connected") { conn.send({ t: "busy" }); setTimeout(() => conn.close(), 500); return; }
        const c = O.conn, k = O.call;                 // الصورة القديمة تفضل لحد ما الجديدة توصل
        O.conn = conn; O.uid = uid; O.call = null; O.badAt = 0;
        if (k) k.close(); if (c) c.close();
        conn.send({ t: "ready" }); tell();
      });
      conn.on("data", d => { if (O.conn === conn && d && d.t === "rot") applyRot(video, +d.r || 0); });
      conn.on("close", () => { if (O.conn === conn) O.badAt = O.badAt || Date.now(); });
    });
    peer.on("call", call => {
      if (!O.conn || call.peer !== O.conn.peer) return call.close();
      O.call = call;
      call.on("stream", s => {
        if (O.call !== call) return;
        O.badAt = 0; hint(""); video.srcObject = s; video.muted = false;
        video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
      });
      call.answer();
    });
    autoReconnect(peer, () => O.peer === peer);
    peer.on("error", e => {
      if (e.type === "unavailable-id") hint("اللينك ده مفتوح في مكان تاني");
      if (peer.destroyed) setTimeout(() => { if (O.peer === peer) open(); }, 4000);
    });
  };
  hint(`كاميرا ${n}: مستني الموبايل`);
  open(); stayAlive();
  every(1000, () => {
    if (["disconnected", "failed", "closed"].includes(pcState(O.call)) && O.call && !O.badAt) O.badAt = Date.now();
    else if (pcState(O.call) === "connected" && O.conn && O.conn.open) O.badAt = 0;
    if (O.badAt && Date.now() - O.badAt > 6000) clear();
  });
}

/* المين: كل الكاميرات واصلة وجاهزة، واللي المخرج يختارها هي اللي تظهر. التبديل فوري. */
function startProgram(room) {
  document.body.classList.add("obs");
  show("v-main");
  const cams = new Map(), box = $("v-main"), inObs = !!window.obsstudio;
  let main = store.get("prog." + room, null), active = null, peer = null, boss = null, fading = null, fadeT = null, live = null, pip = store.get("progpip." + room, null), x = { v: 100, mute: false, ch: {}, ...store.get("progmix." + room, {}) };
  const gfx = document.createElement("div"); box.append(gfx);
  drawGfx(gfx, { ...GFX0, ...store.get("proggfx." + room, {}) });
  const report = () => { if (boss && boss.open) boss.send({ t: "state", uid: main, live }); };
  // OBS بيقول بدأ البث إمتى، والعداد عند المخرج يمشي عليه
  window.addEventListener("obsStreamingStarted", () => { live = Date.now(); store.set("since." + room, live); report(); });
  window.addEventListener("obsStreamingStopped", () => { live = 0; store.set("since." + room, 0); report(); });
  if (inObs && window.obsstudio.getStatus) try { window.obsstudio.getStatus(st => { if (st) { live = st.streaming ? store.get("since." + room, 0) || Date.now() : 0; report(); } }); } catch { /* نسخة قديمة */ }
  const go = (uid, mix) => {
    clearTimeout(fadeT);
    const next = cams.get(uid), prev = main;
    main = uid; store.set("prog." + room, main);
    for (const c of cams.values()) Object.assign(c.video.style, { transition: "none", opacity: 1, zIndex: 1 });
    fading = null;
    if (mix && prev !== uid && next && next.video.srcObject) {
      fading = prev;
      Object.assign(next.video.style, { zIndex: 2, opacity: 0 });
      paint(); void next.video.offsetWidth;
      Object.assign(next.video.style, { transition: `opacity ${mix}ms linear`, opacity: 1 });
      fadeT = setTimeout(() => { fading = null; paint(); }, mix + 60);
    }
    paint();
  };
  // الصوت: كل مصدر على مفتاح لوحده، والكل على المفتاح الرئيسي
  const ax = new (window.AudioContext || window.webkitAudioContext)(), out = ax.createGain(), outMeter = ax.createAnalyser();
  out.connect(outMeter).connect(ax.destination); outMeter.fftSize = 8192;
  document.addEventListener("click", () => ax.resume());
  const wire = c => {
    if (c.au) { c.au.src.disconnect(); c.au.gain.disconnect(); c.au = null; }
    const a = c.video.srcObject ? c.video.srcObject.getAudioTracks() : [];
    if (!a.length) return;
    const src = ax.createMediaStreamSource(new MediaStream(a)), gain = ax.createGain(), an = ax.createAnalyser(), late = ax.createDelay(1);
    gain.gain.value = 0; an.fftSize = 8192; src.connect(late).connect(gain).connect(an).connect(out); c.au = { src, gain, an, late };
  };
  const pipShown = uid => uid === pip && pipBase(main);
  const gains = () => {
    out.gain.setTargetAtTime(x.mute ? 0 : x.v / 100, ax.currentTime, .03);
    for (const [uid, c] of cams) if (c.au) { const h = chan(x, uid); c.au.late.delayTime.setTargetAtTime(Math.min(.8, h.d / 1000), ax.currentTime, .05); c.au.gain.gain.setTargetAtTime(h.mode === "on" || (h.mode === "follow" && (uid === main || pipShown(uid))) ? h.v / 100 : 0, ax.currentTime, .06); }
  };
  const peak = an => { const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b); let k = 0; for (const v of b) k = Math.max(k, Math.abs(v)); return +k.toFixed(3); };
  every(150, () => {
    if (!boss || !boss.open || ![...cams.values()].some(c => c.au)) return;
    const l = { "*": peak(outMeter) }; for (const [uid, c] of cams) if (c.au) l[uid] = peak(c.au.an);
    boss.send({ t: "lvl", l });
  });
  const paint = () => {
    gains();
    for (const [uid, c] of cams) {
      const small = pipShown(uid) && uid !== main, on = uid === main || small;
      if ((c.video.dataset.pip === "1") !== small) { c.video.dataset.pip = small ? "1" : ""; c.video.classList.toggle("pip", small); layVideo(c.video); if (!small) c.video.style.zIndex = 1; }
      if (small) Object.assign(c.video.style, { zIndex: 3, opacity: 1, transition: "none" });
      c.video.classList.toggle("on", on || uid === fading); c.video.muted = true;
      if (on && c.video.paused) c.video.play().catch(() => {});
      const air = on && active !== false;
      if (c.conn.open && c.told !== air) { c.told = air; c.conn.send({ t: "air", on: air }); }
    }
    const c = cams.get(main);
    $("obs-hint").textContent = !cams.size ? "المين: مستني الكاميرات" : c && c.video.srcObject ? "" : "المين: المخرج يختار كاميرا من شاشته";
    $("obs-hint").hidden = inObs || !$("obs-hint").textContent;
  };
  const drop = uid => { const c = cams.get(uid); if (!c) return; cams.delete(uid); if (c.au) { c.au.src.disconnect(); c.au.gain.disconnect(); } c.video.srcObject = null; c.video.remove(); if (c.call) c.call.close(); c.conn.close(); };
  window.addEventListener("obsSourceActiveChanged", e => { active = !!(e.detail && e.detail.active); paint(); });
  const open = () => {
    const pr = peer = new Peer(slotId(room, "main"), peerOpts({ token: "obsmain" }));
    pr.on("connection", conn => {
      if (conn.peer === masterId(room)) {
        conn.on("open", () => { boss = conn; report(); });
        conn.on("data", d => { 
          if (boss !== conn || !d) return;
          if (d.t === "main") go(d.uid || null, Math.max(0, Math.min(3000, +d.mix || 0)));
          if (d.t === "pip") { pip = d.uid || null; store.set("progpip." + room, pip); paint(); }
          if (d.t === "mix" && d.x && d.x.ch) { x = { v: 100, mute: false, ...d.x }; store.set("progmix." + room, x); gains(); }
          if (d.t === "gfx" && d.g) { store.set("proggfx." + room, d.g); drawGfx(gfx, { ...GFX0, ...d.g }); }
        });
        return;
      }
      const uid = String((conn.metadata || {}).uid || conn.peer).slice(0, 40);
      conn.on("open", () => {
        const old = cams.get(uid), video = old ? old.video : document.createElement("video");
        if (!old) { video.playsInline = true; video.autoplay = true; video.muted = true; box.append(video); applyRot(video, 0); }
        cams.set(uid, { conn, video, call: null, badAt: 0, told: undefined });
        if (old) { if (old.au) { old.au.src.disconnect(); old.au.gain.disconnect(); } if (old.call) old.call.close(); old.conn.close(); }
        conn.send({ t: "ready" }); paint();
      });
      conn.on("data", d => { const c = cams.get(uid); if (c && c.conn === conn && d && d.t === "rot") applyRot(c.video, +d.r || 0); });
      conn.on("close", () => { const c = cams.get(uid); if (c && c.conn === conn) c.badAt = c.badAt || Date.now(); });
    });
    pr.on("call", call => {
      const want = call.metadata && call.metadata.uid, c = want ? (cams.get(want) && cams.get(want).conn.peer === call.peer ? cams.get(want) : null) : [...cams.values()].find(k => k.conn.peer === call.peer);
      if (!c) return call.close();
      c.call = call;
      call.on("stream", s => { if (c.call !== call) return; c.badAt = 0; c.video.srcObject = s; c.video.play().catch(() => {}); wire(c); paint(); });
      call.answer();
    });
    autoReconnect(pr, () => peer === pr);
    pr.on("error", e => {
      if (e.type === "unavailable-id") { $("obs-hint").textContent = "شاشة المين مفتوحة في مكان تاني"; $("obs-hint").hidden = inObs; }
      if (pr.destroyed) setTimeout(() => { if (peer === pr) open(); }, 4000);
    });
  };
  paint(); open(); stayAlive();
  every(1000, () => {
    for (const [uid, c] of [...cams]) {
      const st = pcState(c.call);
      if (st === "connected" && c.conn.open) c.badAt = 0;
      else if (c.call && ["disconnected", "failed", "closed"].includes(st)) c.badAt = c.badAt || Date.now();
      if (c.badAt && Date.now() - c.badAt > 6000) drop(uid);
    }
    if (ax.state !== "running") ax.resume();
    paint();
  });
}

/* ============================== البداية ============================== */
document.querySelectorAll("[data-close]").forEach(b => { b.onclick = () => b.closest("dialog").close(); });
document.querySelectorAll("[data-home]").forEach(b => { b.onclick = () => { history.replaceState(null, "", baseUrl()); show("v-join"); }; });
$("m-start").onclick = startMaster;
$("join-form").onsubmit = e => {
  e.preventDefault();
  const c = cleanCode($("join-code").value);
  if (!validCode(c, 8)) { $("join-err").textContent = "الكود 8 حروف وأرقام. راجعه مع المخرج."; return; }
  openShooter(c);
};
function openShooter(room) {
  L.room = room;
  if (store.get("room", "") !== room) store.set("num", 0);
  L.uid = store.get("uid", "") || randomCode(12); store.set("uid", L.uid);
  $("l-name").value = store.get("name", "");
  show("v-lstart");
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return release();
  if (M.on || L.on) keepScreenOn();
  if (L.on) shooterTick();
});
window.addEventListener("online", () => { if (L.on) { L.since = 0; V.since = 0; shooterTick(); } });
window.addEventListener("beforeunload", e => { if (M.on && M.live.size) e.preventDefault(); });

function boot() {
  const given = unpackRelay((location.hash.match(/[&#]t=([\w-]+)/) || [])[1] || "");
  if (given) { relay = given; store.set("relay", relay); }
  const p = new URLSearchParams(location.hash.slice(1)), obs = cleanCode(p.get("obs")), n = Math.floor(+p.get("cam"));
  if (validCode(obs, 8) && p.get("cam") === "main") return startProgram(obs);
  if (validCode(obs, 8) && n > 0 && n < 100) return startObs(obs, n);
  const invited = cleanCode(p.get("r")), room = store.get("room", "");
  if (APP === "home") {                                 // اللينكات القديمة تروح لبرنامج المصور
    if (validCode(invited, 8)) return location.replace(ROOT + "camera/" + location.hash);
    return show("v-home");
  }
  if (APP === "director") return show("v-mstart");
  if (validCode(invited, 8)) openShooter(invited);
  else if (validCode(room, 8)) openShooter(room);
  else show("v-join");
}
// زرار التنزيل بيظهر لما المتصفح يسمح
let installer = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installer = e; document.querySelectorAll("[data-install]").forEach(b => { b.hidden = false; }); });
window.addEventListener("appinstalled", () => document.querySelectorAll("[data-install]").forEach(b => { b.hidden = true; }));
document.querySelectorAll("[data-install]").forEach(b => { b.onclick = async () => { if (!installer) return; installer.prompt(); await installer.userChoice; installer = null; b.hidden = true; }; });
window.addEventListener("hashchange", () => { if (!M.on && !L.on) location.reload(); });
boot();
if ("serviceWorker" in navigator) navigator.serviceWorker.register(ROOT + "sw.js", { scope: ROOT }).catch(() => {});
