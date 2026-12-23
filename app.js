"use strict";
/* ميديا توكي
   M = المخرج (كلام وأوامر)   L = المصور (استقبال الأوامر)   V = كاميرا المصور لـ OBS   O = صفحة OBS
   الصورة والصوت بيمشوا مباشرة بين الأجهزة. الصورة لـ OBS على اتصال منفصل عن المخرج، فلو شاشة المخرج قفلت الصورة ماتتأثرش. */

const $ = id => document.getElementById(id);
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
/* حسابات المخرجين من غير داتا بيز:
   اليوزر + الباسورد -> PBKDF2 -> نص بيبقى مفتاح الغرفة، ونص بصمة للتأكد هي اللي في directors.js.
   الملف ده بتكتبه شاشة إعدادات النظام على GitHub. لو مش موجود، الدخول من غير يوزر. */
const DIRECTORS = Array.isArray(window.TALKY_DIRECTORS) ? window.TALKY_DIRECTORS.filter(d => d && d.user && d.check) : [];
const cleanUser = u => String(u || "").normalize("NFKC").trim().toLowerCase();
async function derive(user, pass) {
  const enc = new TextEncoder(), base = await crypto.subtle.importKey("raw", enc.encode(pass.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: enc.encode("media-talky:v1:" + cleanUser(user)) }, base, 256));
  return { key: [...bits.slice(0, 16)].map(b => ALPHABET[b % 32]).join(""), check: [...bits.slice(16)].map(b => b.toString(16).padStart(2, "0")).join("") };
}
const allowed = a => !!a && DIRECTORS.some(d => cleanUser(d.user) === a.user && d.check === a.check && !d.off);
function openDirector() { // شاشة الدخول لو فيه حسابات، وإلا غرفة التحكم على طول
  const a = store.get("account", null);
  if (DIRECTORS.length && !allowed(a)) { store.set("account", null); return show("v-login"); }
  $("m-who").hidden = $("m-switch").hidden = !DIRECTORS.length;
  if (DIRECTORS.length) $("m-who").textContent = "أهلاً " + a.user;
  show("v-mstart");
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

/* ============================== المخرج ============================== */
const DEFAULT_CUES = ["استعد", "ثبّت الكادر", "كمّل كده", "زووم إن", "زووم أوت", "ظبّط الفوكس",
  "يمين شوية", "شمال شوية", "ارفع شوية", "نزّل شوية", "كادر واسع", "كادر قريب"].map((text, i) => ({ id: "c" + i, text }));
const M = { on: false, key: "", room: "", peer: null, stream: null, ctx: null, src: null, gate: null, meter: null, talking: false, lock: false, live: new Map(), sel: new Set(), air: null, waits: new Map() };
let ns = "";                                       // كل حساب ليه كاميراته وأوامره حتى على نفس الجهاز
let members = {};                                  // uid -> {name, num, muted, byMaster}
let cues = DEFAULT_CUES;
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
    for (let i = 0; i < keys.length; i++) if (ns ? keys[i].startsWith(ns) : !keys[i].includes(":")) try { clips.set(keys[i].slice(ns.length), await toClip(vals[i])); } catch { /* تسجيل تالف */ }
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
    await openMic();
  } catch (e) {
    $("m-err").textContent = e.name === "NotAllowedError" ? "الميكروفون مرفوض. اسمح بيه من إعدادات الموقع في المتصفح وجرّب تاني." : "الميكروفون مافتحش. اقفل أي برنامج تاني بيستخدمه وجرّب تاني.";
    return;
  } finally { $("m-start").disabled = false; }
  const acc = DIRECTORS.length ? store.get("account", null) : null;
  if (DIRECTORS.length && !allowed(acc)) return openDirector();
  if (acc) { M.key = acc.key; ns = ":" + acc.user + ":"; }
  else { M.key = store.get("key", "") || randomCode(16); store.set("key", M.key); }
  members = store.get("members" + ns, {}); cues = store.get("cues" + ns, DEFAULT_CUES);
  $("s-keybox").hidden = !!acc;
  store.set("role", "master");
  M.room = await roomFromKey(M.key);
  M.on = true;
  show("v-master");
  renderCams(); renderCues(); paintTalk(); loadClips();
  keepScreenOn(); stayAlive();
  every(2000, masterTick);
  connectMaster();
}
function netStatus(text, ok) { $("m-net").textContent = text; $("m-net").classList.toggle("ok", ok); }

function connectMaster() {
  if (M.peer) M.peer.destroy();
  netStatus("بيتصل…", false);
  const peer = M.peer = new Peer(masterId(M.room), { ...CFG.peer, token: "k" + M.key.slice(0, 10) });
  let retry = null;
  peer.on("open", () => netStatus("متصل", true));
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
  conn.on("open", () => {
    const old = M.live.get(uid);
    if (old) dropMember(old);
    const name = String(meta.name || "").slice(0, 24);
    const s = members[uid] = members[uid] || { name, muted: false };
    if (!s.num) s.num = freeNum(Math.floor(+meta.num) || 0);
    if (name && !s.byMaster) s.name = name;
    store.set("members" + ns, members);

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
      Object.assign(m, { stale: false, playing: !!d.playing, vol: +d.vol || 0, bat: d.bat, chg: !!d.chg, cam: !!d.cam, obs: !!d.obs, res: String(d.res || "").slice(0, 12), q: d.q, camErr: !!d.camErr });
      m.obsAir = typeof d.air === "boolean" ? d.air : null;
      if (d.ts) m.rtt = Date.now() - d.ts;
      renderCams();
    } else if (d.t === "ack") gotAck(d.id, uid);
    else if (d.t === "thumb" && d.b) {
      const c = cards.get(uid), url = URL.createObjectURL(new Blob([d.b], { type: "image/jpeg" }));
      if (!c) return URL.revokeObjectURL(url);
      const prev = c.img.src; c.img.src = url; c.img.hidden = false;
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
const isAir = uid => { const m = M.live.get(uid); return m && m.obs && m.obsAir !== null ? m.obsAir : M.air === uid; };
function ping(m) {
  const s = members[m.uid] || {};
  send(m, { t: "ping", ts: Date.now(), num: s.num, talking: M.talking && targets().includes(m), air: M.air === m.uid });
}
function route() {
  const to = new Set(targets());
  for (const m of M.live.values()) m.voice.gain.setTargetAtTime(to.has(m) ? 1 : 0, M.ctx.currentTime, .008);
}
function masterTick() {
  if (!M.on) return;
  if (M.ctx.state !== "running") M.ctx.resume();
  for (const m of [...M.live.values()]) {
    ping(m);
    const quiet = Date.now() - m.seen;
    if (quiet > 30000) lost(m);
    else if (quiet > 8000 && !m.stale) { m.stale = true; renderCams(); }
  }
}

/* كروت الكاميرات */
function makeCard(uid) {
  const li = el("li"), pick = el("button", "pick"), img = el("img"), n = el("span", "n"), meta = el("span", "meta"), who = el("span", "who"), name = el("b"), st = el("span"), lamp = el("button", "lamp");
  img.alt = ""; img.hidden = true;
  who.append(name, st); pick.append(img, n, meta, who); li.append(pick, lamp);
  pick.onclick = () => { M.sel.has(uid) ? M.sel.delete(uid) : M.sel.add(uid); targetChanged(); };
  lamp.onclick = () => setAir(M.air === uid ? null : uid);
  return { li, pick, img, n, meta, name, st, lamp };
}
function renderCams() {
  const ids = Object.keys(members).sort((a, b) => members[a].num - members[b].num);
  for (const [uid, c] of cards) if (!members[uid]) { c.li.remove(); cards.delete(uid); }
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
    }
    c.li.className = "cam" + (M.sel.has(uid) ? " sel" : "") + (air ? " air" : "") + (m ? "" : " gone");
    c.pick.setAttribute("aria-pressed", String(M.sel.has(uid)));
    c.pick.setAttribute("aria-label", `كاميرا ${s.num} ${s.name}، ${st}`);
    c.n.textContent = s.num; c.name.textContent = s.name; c.st.textContent = st; c.st.className = warn ? "warn" : "";
    c.meta.replaceChildren();
    if (m) {
      if (m.obs && m.res) c.meta.append(el("span", "", m.res));
      if (typeof m.bat === "number") c.meta.append(el("span", m.bat <= 20 && !m.chg ? "low" : "", m.bat + "%"));
      const bars = el("span", "bars"), lvl = m.stale ? 0 : m.rtt < 120 ? 3 : m.rtt < 350 ? 2 : 1;
      for (let k = 0; k < 3; k++) bars.append(el("u", k < lvl ? "f" : ""));
      c.meta.append(bars);
    }
    const auto = !!m && m.obs && m.obsAir !== null;   // OBS بيقولنا لوحده
    c.lamp.disabled = auto || !m;
    c.lamp.textContent = air ? "على الهوا" : auto ? "مش على الهوا" : "خليها على الهوا";
  });
  $("m-empty").hidden = ids.length > 0;
  paintTarget();
}
function setAir(uid) {
  M.air = uid;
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
    x.onclick = () => { cues = cues.filter(k => k !== c); clips.delete(c.id); db.run("readwrite", s => s.delete(ns + c.id)).catch(() => {}); saveCues(); cueList(); };
    li.append(inp, r, p, x);
    return li;
  }));
}
const saveCues = () => { store.set("cues" + ns, cues); renderCues(); };
function record(c, btn) {
  if (rec) { const same = rec.c === c; rec.mr.stop(); if (same) return; return; }
  $("cue-err").textContent = "";
  stopTalk();
  M.stream.getAudioTracks()[0].enabled = true;
  const mr = new MediaRecorder(M.stream), parts = [];
  rec = { c, mr };
  mr.ondataavailable = e => parts.push(e.data);
  mr.onstop = async () => {
    clearTimeout(rec.timer); rec = null;
    if (!M.talking) M.stream.getAudioTracks()[0].enabled = false;
    const blob = new Blob(parts, { type: mr.mimeType });
    try { clips.set(c.id, await toClip(blob)); await db.run("readwrite", s => s.put(blob, ns + c.id)); }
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
  store.set("members" + ns, members);
  $("d-member").close(); targetChanged();
};
$("mb-del").onclick = () => {
  const m = M.live.get(editing);
  if (m) { send(m, { t: "bye" }); M.live.delete(editing); setTimeout(() => dropMember(m), 400); }
  delete members[editing]; M.sel.delete(editing); if (M.air === editing) M.air = null;
  store.set("members" + ns, members); $("d-member").close(); renderCams();
};

/* زرار الكلام */
function startTalk() {
  if (!M.on || M.talking || rec) return;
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
const typing = () => document.querySelector("dialog[open]") || /INPUT|SELECT/.test(document.activeElement.tagName);
document.addEventListener("keydown", e => {
  if (!M.on || typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === "Space") { e.preventDefault(); if (!e.repeat) M.lock && M.talking ? stopTalk() : startTalk(); return; }
  if (e.repeat || !/^(Digit|Numpad)\d$/.test(e.code)) return;
  const n = +e.code.slice(-1), uid = Object.keys(members).find(u => members[u].num === n);
  if (n === 0) M.sel.clear(); else if (!uid) return; else M.sel.has(uid) ? M.sel.delete(uid) : M.sel.add(uid);
  targetChanged();
});
document.addEventListener("keyup", e => { if (e.code === "Space" && M.on && !typing()) { e.preventDefault(); release(); } });

/* الدعوة و OBS والإعدادات */
const baseUrl = () => location.href.split(/[?#]/)[0];
async function copy(text, btn) {
  const was = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = "اتنسخ"; setTimeout(() => { btn.textContent = was; }, 1500); }
  catch { prompt("انسخ اللينك:", text); }
}
$("m-invite").onclick = $("m-invite2").onclick = () => {
  const q = qrcode(0, "M"); q.addData(baseUrl() + "#r=" + M.room); q.make();
  $("qr").innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $("i-code").textContent = M.room;
  $("i-share").textContent = navigator.share ? "ابعت اللينك" : "انسخ اللينك";
  $("d-invite").showModal();
};
$("i-share").onclick = async () => {
  const url = baseUrl() + "#r=" + M.room;
  if (!navigator.share) return copy(url, $("i-share"));
  try { await navigator.share({ title: "ميديا توكي", text: "افتح اللينك ودوس «شغّل الكاميرا»", url }); } catch { /* قفل المشاركة */ }
};
$("m-obs").onclick = () => {
  const by = {}; for (const u in members) by[members[u].num] = u;
  const nums = [...new Set([1, 2, 3, 4, ...Object.keys(by).map(Number)])].sort((a, b) => a - b);
  $("obs-list").replaceChildren(...nums.map(n => {
    const m = by[n] && M.live.get(by[n]), li = el("li"), b = el("button", "key", "انسخ اللينك");
    b.onclick = () => copy(`${baseUrl()}#obs=${M.room}&cam=${n}`, b);
    li.append(el("b", "", n), el("span", m && m.obs ? "ok" : "", m && m.obs ? "شغالة على OBS " + (m.res || "") : (by[n] && members[by[n]].name) || ""), b);
    return li;
  }));
  $("d-obs").showModal();
};
$("m-settings").onclick = async () => {
  $("s-beep").checked = store.get("beep", true); $("s-key").value = M.key; $("s-err").textContent = "";
  const cur = M.stream.getAudioTracks()[0].getSettings().deviceId;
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
$("s-exit").onclick = () => {
  for (const m of M.live.values()) send(m, { t: "end" });
  M.on = false; store.set("role", ""); store.set("account", null);
  setTimeout(() => location.replace(baseUrl()), 300);
};

/* ============================== المصور ============================== */
const L = { on: false, room: "", uid: "", num: 0, cam: false, peer: null, conn: null, call: null, ctx: null, talking: false, air: false, ended: false, paused: false, seen: 0, since: 0, downAt: 0, alarms: 0, wasUp: false, vol: 100 };
const V = { peer: null, conn: null, call: null, slot: 0, stream: null, facing: "environment", since: 0, badAt: 0, air: null, busy: false, err: false, res: "", opening: false };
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
    $("l-gocam").disabled = true;
    try { await openCamera(); }
    catch (e) {
      $("l-err").textContent = e.name === "NotAllowedError" ? "الكاميرا مرفوضة. اسمح بيها من إعدادات الموقع في المتصفح وجرّب تاني."
        : !navigator.mediaDevices ? "الكاميرا محتاجة الصفحة تتفتح بلينك https." : "الكاميرا مافتحتش. اقفل DroidCam أو أي برنامج بيستخدمها وجرّب تاني.";
      return;
    } finally { $("l-gocam").disabled = false; }
  }
  L.on = true; L.cam = cam; L.num = store.get("num", 0);
  setVolume(store.get("vol", 100));
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: "أوامر المخرج شغالة", artist: "ميديا توكي", artwork: [{ src: "icons/icon-512.png", sizes: "512x512", type: "image/png" }] });
    navigator.mediaSession.setActionHandler("play", resumeAudio);
    navigator.mediaSession.setActionHandler("pause", () => { L.paused = true; keep.pause(); remote.pause(); paintShooter(); pong(); });
  }
  if (navigator.getBattery) navigator.getBattery().then(b => { battery = b; }).catch(() => {});
  store.set("role", "listener"); store.set("room", L.room);
  $("v-listen").classList.toggle("cam", cam); $("l-flip").hidden = !cam; $("cam-tools").hidden = !cam;
  show("v-listen");
  if (cam && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
  keepScreenOn(); stayAlive();
  every(2000, shooterTick); if (cam) every(1500, sendThumb);
  connectShooter(); if (cam) connectVideo();
}
function resumeAudio() {
  L.paused = false; L.ctx.resume(); keep.play().catch(() => {});
  if (remote.srcObject) remote.play().catch(() => {}).finally(() => { paintShooter(); pong(); });
  paintShooter();
}
const audioOk = () => !L.paused && !keep.paused && !!remote.srcObject && !remote.paused;
const linkUp = () => !!(L.conn && L.conn.open) && pcState(L.call) === "connected";
const onAir = () => (V.air !== null ? V.air : L.air);
function pong(ts) {
  if (L.conn && L.conn.open) L.conn.send({ t: "pong", ts, playing: audioOk(), vol: L.vol, bat: battery ? Math.round(battery.level * 100) : null, chg: battery ? battery.charging : false,
    cam: L.cam, obs: obsUp(), air: obsUp() ? V.air : null, res: V.res, q: store.get("quality", 2160), camErr: L.cam && V.err });
}

function connectShooter() {
  if (L.peer) { const p = L.peer; L.peer = null; p.destroy(); }
  L.conn = L.call = null; L.talking = false; L.since = Date.now();
  const peer = L.peer = new Peer({ ...CFG.peer });
  peer.on("open", () => { if (L.peer === peer && !(L.conn && L.conn.open)) dial(); });
  peer.on("call", call => {
    if (L.peer !== peer || call.peer !== masterId(L.room)) return call.close();
    L.call = call;
    call.on("stream", s => { remote.srcObject = s; remote.volume = L.vol / 100; if (!L.paused) remote.play().catch(() => {}).finally(() => { paintShooter(); pong(); }); });
    call.answer();                                   // مفيش صوت راجع للمخرج
    call.peerConnection.addEventListener("connectionstatechange", () => { paintShooter(); pong(); });
  });
  autoReconnect(peer, () => L.peer === peer);
  peer.on("error", paintShooter);
  paintShooter();
}
function dial() {
  L.since = Date.now();
  const conn = L.conn = L.peer.connect(masterId(L.room), { reliable: true, metadata: { uid: L.uid, name: store.get("name", ""), num: L.num, cam: L.cam } });
  conn.on("open", () => { L.seen = Date.now(); L.ended = false; paintShooter(); });
  conn.on("data", d => {
    if (L.conn !== conn || !d) return;
    L.seen = Date.now();
    if (d.t === "ping") {
      L.talking = !!d.talking; L.air = !!d.air;
      if (d.num && d.num !== L.num) { L.num = d.num; store.set("num", d.num); if (L.cam) dialObs(); }
      pong(d.ts);
    } else if (d.t === "cue") { conn.send({ t: "ack", id: d.id }); showCue(String(d.text).slice(0, 40), d.say); }
    else if (d.t === "vol") { setVolume(d.v); pong(); }
    else if (d.t === "name") store.set("name", String(d.name).slice(0, 24));
    else if (d.t === "quality") changeCamera({ quality: d.q });
    else if (d.t === "end") L.ended = true;
    else if (d.t === "bye") return leave();
    paintShooter();
  });
  conn.on("close", () => { if (L.conn === conn) { L.conn = null; L.talking = false; L.since = Date.now() - 5000; paintShooter(); } });
}
let cueTimer = null;
function showCue(text, say) {
  $("l-cue").textContent = text; $("l-cue").hidden = false;
  clearTimeout(cueTimer); cueTimer = setTimeout(() => { $("l-cue").hidden = true; }, 6000);
  const li = el("li", "", text); li.append(el("time", "", new Date().toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" })));
  $("l-log").prepend(li); while ($("l-log").children.length > 4) $("l-log").lastChild.remove();
  if (say && !L.paused && window.speechSynthesis) { // المخرج ماسجلش الأمر: الموبايل يقراه لو عنده صوت عربي
    const v = speechSynthesis.getVoices().find(x => /^ar/i.test(x.lang));
    if (v) { const u = new SpeechSynthesisUtterance(text); u.voice = v; u.lang = v.lang; u.volume = L.vol / 100; setTimeout(() => speechSynthesis.speak(u), 150); }
  }
}
function paintShooter() {
  if (!L.on) return;
  const up = linkUp(), box = $("v-listen").classList, air = onAir() && (up || V.air !== null), talk = up && L.talking;
  box.toggle("air", air); box.toggle("talk", talk); box.toggle("lost", !up);
  let a = "جاهز", b = "هتسمع أول ما المخرج يتكلم";
  if (L.cam && V.err) { a = "الكاميرا واقفة"; b = "بنحاول نفتحها تاني"; }
  else if (L.paused) { a = "الصوت واقف"; b = "مش هتسمع الأوامر لحد ما ترجّعه"; }
  else if (talk) { a = "المخرج بيتكلم"; b = air ? "إنت على الهوا" : ""; }
  else if (air) { a = "على الهوا"; b = up ? "" : "اتصال المخرج قاطع"; }
  else if (!up) { a = L.ended ? "المخرج قفل الغرفة" : "مستني المخرج"; b = "هيتصل لوحده"; }
  else if (L.cam && innerHeight > innerWidth) b = "لف الموبايل بالعرض عشان الصورة تملى OBS";
  else if (L.cam) b = obsUp() ? "واصل على OBS " + V.res : V.busy ? "رقم الكاميرا مستخدم على OBS" : "مستني OBS يفتح الكاميرا";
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
    if (now - L.since > 7000) {
      if (L.peer && L.peer.open && !(L.conn && L.conn.open)) { const c = L.conn; L.conn = null; if (c) c.close(); dial(); }
      else connectShooter();
    }
  }
  if (L.cam) videoTick();
  paintShooter();
}
function leave() {
  store.set("role", ""); store.set("room", ""); store.set("num", 0);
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
    const h = store.get("quality", 2160), wantMic = store.get("phoneMic", false);
    const video = { facingMode: { ideal: V.facing }, width: { ideal: h * 16 / 9 }, height: { ideal: h }, frameRate: { ideal: 30 } };
    if (V.stream) V.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); // أغلب الموبايلات مابتفتحش كاميرتين مع بعض
    let s;
    try { s = await navigator.mediaDevices.getUserMedia({ video, audio: wantMic ? { echoCancellation: true, noiseSuppression: false, autoGainControl: true } : false }); }
    catch (e) { if (!wantMic) throw e; store.set("phoneMic", false); s = await navigator.mediaDevices.getUserMedia({ video }); }
    V.stream = s; V.err = false;
    const t = s.getVideoTracks()[0];
    t.contentHint = "motion";
    t.onended = () => { V.err = true; };
    $("l-video").srcObject = s; $("l-video").play().catch(() => {});
    const caps = t.getCapabilities ? t.getCapabilities() : {};
    if (caps.focusMode && caps.focusMode.includes("continuous")) t.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    $("l-zoomwrap").hidden = !(caps.zoom && caps.zoom.max > caps.zoom.min);
    if (caps.zoom) { const z = $("l-zoom"); z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 10); z.step = caps.zoom.step || .1; z.value = t.getSettings().zoom || 1; }
  } catch (e) { V.err = true; throw e; } finally { V.opening = false; }
}
async function changeCamera(o) {
  if (!L.cam || V.opening) return;
  if (o.quality && [720, 1080, 1440, 2160].includes(+o.quality)) store.set("quality", +o.quality);
  if (o.flip) V.facing = V.facing === "environment" ? "user" : "environment";
  try { await openCamera(); } catch { return paintShooter(); }
  const senders = V.call && V.call.peerConnection ? V.call.peerConnection.getSenders() : [], vs = senders.find(s => s.track && s.track.kind === "video");
  if (o.mic || !vs) return dialObs();
  try { // تبديل من غير ما الصورة تقطع على OBS
    await vs.replaceTrack(V.stream.getVideoTracks()[0]);
    const as = senders.find(s => s.track && s.track.kind === "audio"); if (as) await as.replaceTrack(V.stream.getAudioTracks()[0] || null);
    tuneSender(vs);
  } catch { dialObs(); }
}
function tuneSender(s) {
  const st = s.track.getSettings(), h = Math.min(st.width || 1280, st.height || 720), p = s.getParameters();
  if (!p.encodings || !p.encodings.length) return;
  p.encodings[0].maxBitrate = BITRATE.find(b => h >= b[0])[1]; p.encodings[0].maxFramerate = 30;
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
  const rate = "x-google-start-bitrate=8000;x-google-max-bitrate=50000";
  sdp = sdp.replace(/(a=fmtp:\d+ [^\r\n]*profile-level-id=[0-9a-f]{4})[0-9a-f]{2}/gi, (_, x) => x + "34");
  for (const [line, pt] of sdp.matchAll(/a=rtpmap:(\d+) (?:H264|VP8|VP9)\/90000/g)) {
    const f = new RegExp(`(a=fmtp:${pt} [^\\r\\n]+)`);
    sdp = f.test(sdp) ? sdp.replace(f, "$1;" + rate) : sdp.replace(line, line + `\r\na=fmtp:${pt} ${rate}`);
  }
  return sdp;
}
const obsUp = () => !!(V.conn && V.conn.open) && pcState(V.call) === "connected";
function connectVideo() {
  if (V.peer) { const p = V.peer; V.peer = null; p.destroy(); }
  V.conn = V.call = null; V.since = Date.now();
  const peer = V.peer = new Peer({ ...CFG.peer });
  peer.on("open", () => { if (V.peer === peer && !obsUp()) dialObs(); });
  autoReconnect(peer, () => V.peer === peer);
  peer.on("error", () => {});
}
function dropObs() { const c = V.conn, k = V.call; V.conn = V.call = null; V.air = null; V.res = ""; V.badAt = 0; if (k) k.close(); if (c) c.close(); }
function dialObs() {
  dropObs(); V.since = Date.now();
  if (!L.num || !V.stream || !V.peer || !V.peer.open) return;
  const id = slotId(L.room, L.num), conn = V.conn = V.peer.connect(id, { reliable: true, metadata: { uid: L.uid } });
  conn.on("data", d => {
    if (V.conn !== conn || !d) return;
    if (d.t === "busy") { V.busy = true; return dropObs(); }
    if (d.t === "ready") {
      V.busy = false; V.since = Date.now();
      const call = V.call = V.peer.call(id, V.stream, { sdpTransform: preferH264 }), pc = call.peerConnection, set = pc.setRemoteDescription.bind(pc);
      pc.setRemoteDescription = d => set({ type: d.type, sdp: boost(d.sdp) }).catch(() => set(d));
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "connected") { const s = pc.getSenders().find(x => x.track && x.track.kind === "video"); if (s) tuneSender(s); }
        paintShooter(); pong();
      });
    }
    if (d.t === "air") { V.air = typeof d.on === "boolean" ? d.on : null; paintShooter(); pong(); }
  });
  conn.on("close", () => { if (V.conn === conn) { dropObs(); V.since = Date.now() - 3000; paintShooter(); } });
}
async function videoTick() {
  const now = Date.now(), t = V.stream && V.stream.getVideoTracks()[0];
  if (!document.hidden && !V.opening && (V.err || !t || t.readyState === "ended")) { changeCamera({}); return; }
  if (obsUp()) {
    V.badAt = 0;
    const pc = V.call.peerConnection;
    (await pc.getStats()).forEach(r => { if (r.type === "outbound-rtp" && r.kind === "video" && r.frameHeight) { const h = Math.min(r.frameWidth, r.frameHeight); V.res = h >= 2100 ? "4K" : h + "p"; } });
    return;
  }
  if (["disconnected", "failed"].includes(pcState(V.call)) && !V.badAt) V.badAt = now;
  if (V.badAt ? now - V.badAt > 4000 : now - V.since > 6000) { if (V.peer && V.peer.open) dialObs(); else if (now - V.since > 12000) connectVideo(); }
}
const thumbCanvas = document.createElement("canvas");
function sendThumb() {
  const v = $("l-video");
  if (document.hidden || !v.videoWidth || V.err || !linkUp() || L.conn.dataChannel.bufferedAmount > 60000) return;
  thumbCanvas.width = 384; thumbCanvas.height = 216;
  const k = Math.min(384 / v.videoWidth, 216 / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k, g = thumbCanvas.getContext("2d");
  g.fillRect(0, 0, 384, 216); g.drawImage(v, (384 - w) / 2, (216 - h) / 2, w, h);
  thumbCanvas.toBlob(async b => { if (b && linkUp()) L.conn.send({ t: "thumb", b: await b.arrayBuffer() }); }, "image/jpeg", .55);
}

$("l-form").onsubmit = e => { e.preventDefault(); startShooter(true); };
$("l-goaudio").onclick = () => startShooter(false);
$("l-vol").oninput = e => { setVolume(e.target.value); pong(); };
$("l-test").onclick = () => localTone([[880, .2], [0, .03], [1175, .3]]);
$("l-resume").onclick = resumeAudio;
$("l-leave").onclick = leave;
$("l-flip").onclick = () => changeCamera({ flip: true });
$("l-zoom").oninput = e => { const t = V.stream && V.stream.getVideoTracks()[0]; if (t) t.applyConstraints({ advanced: [{ zoom: +e.target.value }] }).catch(() => {}); };
$("l-tools").onclick = () => { $("l-quality").value = store.get("quality", 2160); $("l-mic").checked = store.get("phoneMic", false); $("d-tools").showModal(); };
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
    const peer = O.peer = new Peer(slotId(room, n), { ...CFG.peer, token: "obs" + n });
    peer.on("connection", conn => {
      const uid = String((conn.metadata || {}).uid || "");
      conn.on("open", () => {
        if (O.conn && O.uid !== uid && pcState(O.call) === "connected") { conn.send({ t: "busy" }); setTimeout(() => conn.close(), 500); return; }
        const c = O.conn, k = O.call;                 // الصورة القديمة تفضل لحد ما الجديدة توصل
        O.conn = conn; O.uid = uid; O.call = null; O.badAt = 0;
        if (k) k.close(); if (c) c.close();
        conn.send({ t: "ready" }); tell();
      });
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

/* ============================== البداية ============================== */
document.querySelectorAll("[data-close]").forEach(b => { b.onclick = () => b.closest("dialog").close(); });
document.querySelectorAll("[data-home]").forEach(b => { b.onclick = () => { history.replaceState(null, "", baseUrl()); show("v-home"); }; });
$("go-master").onclick = openDirector;
$("m-switch").onclick = () => { store.set("account", null); openDirector(); };
$("login-form").onsubmit = async e => {
  e.preventDefault();
  const user = cleanUser($("lg-user").value), btn = $("lg-go");
  $("lg-err").textContent = ""; btn.disabled = true; btn.textContent = "بيدخل…";
  const a = { user, ...await derive(user, $("lg-pass").value) };
  btn.disabled = false; btn.textContent = "دخول";
  if (!allowed(a)) { $("lg-err").textContent = "اليوزر أو الباسورد غلط."; $("lg-pass").select(); return; }
  $("lg-pass").value = ""; store.set("account", a); openDirector();
};

/* ---------- إعدادات النظام للمطور ----------
   الحماية الحقيقية هي الـ GitHub token: من غيره محدش يقدر يغيّر المستخدمين.
   الـ token متخزن على جهاز المطور بس، ومتشفر بباسورد المطور. */
const D = { repo: "", token: "", list: [], sha: null, editing: null };
const b64 = u8 => btoa(String.fromCharCode(...u8)), unb64 = t => Uint8Array.from(atob(t.replace(/\s/g, "")), c => c.charCodeAt(0));
const adErr = t => { $("ad-err").textContent = t; }, adMsg = t => { $("ad-msg").textContent = t; };
async function devKey(pass, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function gh(method, body) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${D.repo}/contents/directors.js`, { method, cache: "no-store", headers: { Authorization: "Bearer " + D.token, Accept: "application/vnd.github+json" }, body: body && JSON.stringify(body) });
  } catch { throw new Error("مفيش اتصال بـ GitHub. راجع النت وجرّب تاني."); }
  if (res.status === 401) throw new Error("الـ token غلط أو انتهى. اعمل واحد جديد واربط تاني.");
  if (res.status === 409 || res.status === 422) throw new Error("القايمة اتغيرت من مكان تاني. ادخل من جديد وكرر التعديل.");
  if (res.status === 403 || (res.status === 404 && method === "PUT")) throw new Error("الـ token مالوش صلاحية كتابة. خلي Contents تبقى Read and write للـ Repository ده.");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("GitHub رد بخطأ " + res.status + ". جرّب بعد شوية.");
  return res.json();
}
async function loadDirectors() {
  const f = await gh("GET");
  D.sha = f ? f.sha : null; D.list = [];
  if (f) {
    const t = new TextDecoder().decode(unb64(f.content)), m = t.match(/=\s*(\[[\s\S]*\])\s*;/);
    if (!m) throw new Error("ملف directors.js مكتوب غلط. صلّحه أو امسحه من GitHub.");
    D.list = JSON.parse(m[1]);
  }
}
async function saveDirectors(list) {
  const text = "// الملف ده بتكتبه شاشة إعدادات النظام. ماتعدلوش بإيدك.\nwindow.TALKY_DIRECTORS = " + JSON.stringify(list, null, 2) + ";\n";
  const res = await gh("PUT", { message: "Update directors", content: b64(new TextEncoder().encode(text)), ...(D.sha ? { sha: D.sha } : {}) });
  D.sha = res.content.sha; D.list = list;
  adMsg("اتحفظ على GitHub. التغيير بيشتغل في البرنامج بعد دقيقة أو اتنين.");
}
async function devBusy(form, fn) { // يقفل الزراير لحد ما الطلب يخلص
  const btns = [...$("v-admin").querySelectorAll("button")];
  adErr(""); adMsg("لحظة…"); btns.forEach(b => { b.disabled = true; });
  try { await fn(); if ($("ad-msg").textContent === "لحظة…") adMsg(""); }
  catch (e) { adMsg(""); adErr(e.message); }
  finally { btns.forEach(b => { b.disabled = false; }); }
}
function openAdmin() {
  D.token = ""; D.editing = null; adErr(""); adMsg("");
  const saved = store.get("dev", null);
  $("dev-setup").hidden = !!saved; $("dev-login").hidden = !saved; $("dev-panel").hidden = $("ad-out").hidden = true;
  if (!saved && !$("dv-repo").value && /\.github\.io$/.test(location.hostname)) {
    const o = location.hostname.split(".")[0]; $("dv-repo").value = o + "/" + (location.pathname.split("/").filter(x => x && !/\.html$/.test(x))[0] || location.hostname);
  }
  show("v-admin");
}
function openPanel() {
  $("dev-setup").hidden = $("dev-login").hidden = true; $("dev-panel").hidden = false;
  editDirector(null); renderDirectors();
}
function editDirector(user) {
  D.editing = user;
  $("dir-title").textContent = user ? "باسورد جديد لـ " + user : "مخرج جديد";
  $("ad-user").value = user || ""; $("ad-user").readOnly = !!user; $("ad-pass").value = "";
  $("ad-go").textContent = user ? "غيّر الباسورد" : "ضيف المخرج"; $("ad-cancel").hidden = !user;
  if (user) $("ad-pass").focus();
}
function renderDirectors() {
  $("dir-empty").hidden = D.list.length > 0;
  $("dir-list").replaceChildren(...D.list.map(d => {
    const li = el("li", d.off ? "off" : ""), row = el("div", "row");
    const act = (text, fn) => { const b = el("button", "key", text); b.setAttribute("aria-label", text + " " + d.user); b.onclick = fn; row.append(b); return b; };
    act(d.off ? "شغّله" : "وقّفه", () => devBusy(null, async () => { await saveDirectors(D.list.map(x => { if (x !== d) return x; const { off, ...rest } = x; return off ? rest : { ...rest, off: true }; })); renderDirectors(); }));
    act("باسورد جديد", () => editDirector(d.user));
    let sure = false;
    const del = act("امسحه", () => {
      if (!sure) { sure = true; del.textContent = "متأكد؟"; setTimeout(() => { sure = false; del.textContent = "امسحه"; }, 3000); return; }
      if (D.list.length === 1) return adErr("ده آخر مخرج، ولو اتمسح الدخول هيبقى من غير يوزر. وقّفه بدل ما تمسحه.");
      devBusy(null, async () => { await saveDirectors(D.list.filter(x => x !== d)); editDirector(null); renderDirectors(); });
    });
    li.append(el("b", "", d.user), el("span", "", d.off ? "موقوف" : "شغال"), row);
    return li;
  }));
}
$("go-admin").onclick = openAdmin;
$("dev-setup").onsubmit = e => {
  e.preventDefault();
  devBusy(e.target, async () => {
    D.repo = $("dv-repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, ""); D.token = $("dv-token").value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(D.repo)) throw new Error("اكتب الـ Repository كده: username/media-talky");
    await loadDirectors();
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const box = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await devKey($("dv-new").value, salt), new TextEncoder().encode(D.token)));
    store.set("dev", { repo: D.repo, salt: b64(salt), iv: b64(iv), box: b64(box) });
    $("dv-token").value = $("dv-new").value = "";
    openPanel();
  });
};
$("dev-login").onsubmit = e => {
  e.preventDefault();
  devBusy(e.target, async () => {
    const s = store.get("dev", null);
    try { D.token = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, await devKey($("dv-pass").value, unb64(s.salt)), unb64(s.box))); }
    catch { throw new Error("باسورد المطور غلط."); }
    D.repo = s.repo; $("dv-pass").value = "";
    await loadDirectors(); openPanel();
  });
};
$("dv-reset").onclick = () => { store.set("dev", null); openAdmin(); };
$("ad-gen").onclick = () => { $("ad-pass").value = randomCode(12).toLowerCase().replace(/(.{4})(?=.)/g, "$1-"); };
$("ad-cancel").onclick = () => editDirector(null);
$("dir-form").onsubmit = e => {
  e.preventDefault();
  $("ad-out").hidden = true;
  devBusy(e.target, async () => {
    const user = cleanUser($("ad-user").value), pass = $("ad-pass").value.trim(), old = D.list.find(d => cleanUser(d.user) === user);
    if (!user) throw new Error("اكتب اليوزر.");
    if (pass.length < 10) throw new Error("الباسورد أقل من 10 حروف.");
    if (old && !D.editing) throw new Error("اليوزر ده موجود. اختار «باسورد جديد» من القايمة أو اكتب يوزر تاني.");
    const { check } = await derive(user, pass);
    await saveDirectors(old ? D.list.map(d => (d === old ? { ...d, check } : d)) : [...D.list, { user, check }]);
    $("ad-line").value = `ميديا توكي\n${baseUrl()}\nاليوزر: ${user}\nالباسورد: ${pass}`;
    $("ad-out").hidden = false;
    editDirector(null); renderDirectors();
  });
};
$("ad-copy").onclick = () => copy($("ad-line").value, $("ad-copy"));
$("ad-exit").onclick = () => { D.token = ""; D.list = []; $("ad-line").value = ""; location.hash = ""; location.replace(baseUrl()); };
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
  const p = new URLSearchParams(location.hash.slice(1)), obs = cleanCode(p.get("obs")), n = Math.floor(+p.get("cam"));
  if (validCode(obs, 8) && n > 0 && n < 100) return startObs(obs, n);
  if (location.hash === "#admin") return openAdmin();
  const invited = cleanCode(p.get("r")), role = store.get("role", ""), room = store.get("room", "");
  if (validCode(invited, 8)) openShooter(invited);
  else if (role === "master") openDirector();
  else if (role === "listener" && validCode(room, 8)) openShooter(room);
  else show("v-home");
}
window.addEventListener("hashchange", () => { if (!M.on && !L.on) location.reload(); });
boot();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
