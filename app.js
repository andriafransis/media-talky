"use strict";
/* AVA Bigol FOR Live
   M = المخرج (كلام وأوامر)   L = المصور (استقبال الأوامر)   V = كاميرا المصور للبث   O = صفحة البث
   الصورة والصوت بيمشوا مباشرة بين الأجهزة. الصورة للبث على اتصال منفصل عن المخرج، فلو شاشة المخرج قفلت الصورة ماتتأثرش. */

// 3 صفحات بتشتغل بنفس الملف: director/ للمخرج، camera/ للمصور، والصفحة الرئيسية لشاشة البث.
// كل صفحة فيها شاشاتها بس، واللي مش موجود بيترد بداله عنصر فاضي.
const APP = document.body.dataset.app || "home";
const ROOT = new URL(document.body.dataset.root || "./", location.href.split(/[?#]/)[0]).href;
const STUDIO = window.studio || null;               // شغالين جوه برنامج الويندوز
const ghosts = {};
const RC = { all: new Set(), talk: false, push: null }, lazyRc = () => { if (RC.push && RC.all.size) RC.push(); };   // موبايلات المخرج المتصلة
const $ = id => document.getElementById(id) || (ghosts[id] = ghosts[id] || document.createElement("input"));
const CFG = window.TALKY_CONFIG || {};
const SITE = STUDIO && CFG.site ? CFG.site : ROOT;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const store = {
  get(k, d) { try { const v = localStorage.getItem("talky." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("talky." + k, JSON.stringify(v)); return true; } catch { return false; /* التخزين مقفول أو مليان */ } }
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
   بياناته متخزنة عند المخرج وبتتبعت جوه لينكات الدعوة والبث، مش مكتوبة في الـ Repository. */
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
function layVideo(v) { // box = مكان الصورة بالنسبة المئوية: x, y, عرض, طول, وطريقة الملو
  const r = +v.dataset.r || 0, side = r % 180 !== 0, [x, y, w, h, fit] = v.dataset.box ? JSON.parse(v.dataset.box) : [0, 0, 100, 100, "contain"], W = w + "vw", H = h + "vh";
  Object.assign(v.style, { inset: "auto", left: x + w / 2 + "vw", top: y + h / 2 + "vh", width: side ? H : W, height: side ? W : H, objectFit: fit, transform: `translate(-50%,-50%) rotate(${r}deg)` + (v.dataset.f === "1" ? (side ? " scaleY(-1)" : " scaleX(-1)") : "") });
}
/* اتنين مع بعض: a الصورة الأساسية، و b المصدر التاني. page = نسبة صفحة الـ PDF لو بالطول */
function duoRects(d, main, bar = 0) {
  if (d.box) return { a: [0, 0, 100, 100, "contain"], b: [...d.box, "cover"] }; // مكان حر من المحرر
  const H = 100 - bar, flat = u => u === "s-doc" || u === "s-screen", pg = +d.page || 0, side = d.lay === "r" || d.lay === "l", min = pg * H * 9 / 16;
  const fit = u => (u === "s-doc" && pg ? "cover" : flat(u) || !side ? "contain" : "cover");
  let s = Math.max(15, Math.min(60, +d.sz || 34));
  if (side) {
    if (d.uid === "s-doc" && pg) s = Math.max(s, min); else if (main === "s-doc" && pg) s = Math.min(s, 100 - min);
    const b = d.lay === "r" ? [100 - s, 0, s, H] : [0, 0, s, H], a = d.lay === "r" ? [0, 0, 100 - s, H] : [s, 0, 100 - s, H];
    return { a: [...a, fit(main)], b: [...b, fit(d.uid)] };
  }
  if (d.lay === "h") return { a: [0, 0, 49.8, H, fit(main)], b: [50.2, 0, 49.8, H, fit(d.uid)] };
  let w = s, h = s; if (d.uid === "s-doc" && pg) { h = Math.min(H - 12, s * 16 / 9 / pg); w = h * pg * 9 / 16; }
  return { a: [0, 0, 100, 100, "contain"], b: [d.lay === "cr" ? 97 - w : 3, H - h - 4, w, h, fit(d.uid)] };
}
const barPct = g => (g && g.bar && g.bar.on ? (g.barS ? (g.barS.y > 1 ? 0 : +g.barS.h) : 0) || (g.barS && g.barS.y > 1 ? 0 : { s: 5.6, l: 10 }[g.bar.size] || 7) : 0);
const keyBox = (k, bar) => { if (k.box) return k.box; const z = Math.max(25, Math.min(100, +k.sz || 100)); return z === 100 && k.pos !== "l" && k.pos !== "r" ? null : [k.pos === "l" ? 0 : k.pos === "r" ? 100 - z : (100 - z) / 2, 100 - bar - z, z, z]; };
/* تقريب وألوان المصدر: على الفيديو نفسه من غير ما نقلل جودته */
function wear(v, l = {}) {
  const f = [["brightness", l.b], ["contrast", l.c], ["saturate", l.s]].filter(x => x[1] !== undefined && +x[1] !== 100).map(([n, a]) => `${n}(${a}%)`).join(" "); if (v.style.filter !== f) v.style.filter = f;
  const z = Math.max(100, Math.min(300, +l.z || 100)), c = (1 - 100 / z) * 100, L = c * (1 + (+l.px || 0) / 100) / 2, U = c * (1 + (+l.py || 0) / 100) / 2;
  v.style.objectViewBox = z > 100 ? `inset(${U.toFixed(2)}% ${(c - L).toFixed(2)}% ${(c - U).toFixed(2)}% ${L.toFixed(2)}%)` : "";
}
/* الكروما: كارت الشاشة بيشيل اللون ويسيب الباقي شفاف */
function makeKeyer(kc) {
  let gl = null, prog = null;
  const init = () => {
    gl = kc.getContext("webgl", { premultipliedAlpha: true, alpha: true }); if (!gl) return false;
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 p;varying vec2 u;void main(){u=vec2(p.x,1.-p.y);gl_Position=vec4(p*2.-1.,0,1);}"));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `precision mediump float;varying vec2 u;uniform sampler2D t;uniform vec3 k;uniform float a,b;
      vec2 cc(vec3 c){return vec2(-.169*c.r-.331*c.g+.5*c.b,.5*c.r-.419*c.g-.081*c.b);}
      void main(){vec3 c=texture2D(t,u).rgb;float m=smoothstep(a,a+b,distance(cc(c),cc(k)));
      if(k.g>k.b)c.g=min(c.g,max(c.r,c.b)*1.06);else c.b=min(c.b,max(c.r,c.g)*1.06);gl_FragColor=vec4(c*m,m);}`));
    gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const l = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [n, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, n, v);
    return true;
  };
  return (v, w, h, key) => {
    if (!gl && !init()) return;
    if (kc.width !== w || kc.height !== h) { kc.width = w; kc.height = h; gl.viewport(0, 0, w, h); }
    const c = parseInt(key.color.slice(1), 16), u = n => gl.getUniformLocation(prog, n);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v); } catch { /* إطار لسه مش جاهز */ }
    gl.uniform3f(u("k"), (c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255); gl.uniform1f(u("a"), key.sim / 100); gl.uniform1f(u("b"), Math.max(.005, key.smooth / 100));
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
}

/* ---------- الجرافيك: نفس الرسم على البث وعلى شاشة الهوا عند المخرج ---------- */
const GFX0 = { color: "#ffb833", lt: null, logo: "", logoOn: false, logo2: "", logo2On: false, logo3: "", logo3On: false, occ: "", occOn: false, logoSize: 14, fx: "flip", fx2: "float", fxSpeed: "m", pos: null, barS: null, layers: null, assets: null, split: null, title: null, card: null, black: false, bar: null, clock: false, tagMode: "none", tag: "" };
const FX = ["none", "flip", "float", "shine", "pulse", "swing", "all"]; // حركة اللوجوهات
function drawGfx(box, g) {
  if (!box.firstChild) {
    box.className = "gfx";
    box.innerHTML = '<div class="lays"></div><div class="fb"></div><div class="col cl"><i class="logo l1"><em><img alt=""><u></u></em></i><span class="tag"></span></div><div class="col cr"><div><i class="logo l3"><em><img alt=""><u></u></em></i><i class="logo l2"><em><img alt=""><u></u></em></i></div><span class="occ"></span></div><div class="top"><time class="clock"></time></div><div class="lt"><b></b><span></span></div><div class="bar"><b></b><div><p></p></div></div><div class="slate"><strong></strong><time></time></div><div class="ttl"></div><div class="black"></div>';
  }
  redrawGfx.set(box, g);
  const q = c => box.querySelector(c), on = (c, v) => q(c).classList.toggle("on", !!v);
  box.style.setProperty("--brand", /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : GFX0.color);
  if (g.lt) { q(".lt b").textContent = g.lt.n; q(".lt span").textContent = g.lt.t; q(".lt span").hidden = !g.lt.t; }
  for (const [c, src, show] of [[".l1", g.logo, g.logoOn], [".l2", g.logo2, g.logo2On], [".l3", g.logo3, g.logo3On]]) { // الكنيسة شمال، والشفيعة والمناسبة يمين
    const im = q(c + " img");
    if (/^data:image\/[\w.+-]+;base64,[\w+/=]+$/.test(src) && im.getAttribute("src") !== src) { im.src = src; q(c).style.setProperty("--img", `url("${src}")`); }
    q(c).dataset.fx = FX.includes(c === ".l1" ? g.fx : g.fx2) ? (c === ".l1" ? g.fx : g.fx2) : "none";
    on(c, show && src);
  }
  for (const k in HOME) { // العنصر اللي المخرج حركه بيبقى حر، والباقي في مكانه الأصلي
    const e = q("." + k), st = g.pos && g.pos[k], free = e.classList.contains("free");
    if (st && !free) { if (k !== "lt") q(".fb").append(e); e.classList.add("free"); }
    if (!st && free) { e.classList.remove("free"); e.style.cssText = ""; if (e.dataset.shape) delete e.dataset.shape; if (HOME[k]) { const h = q(HOME[k][0]); h.insertBefore(e, h.children[HOME[k][1]] || null); } if (k[0] === "l" && k !== "lt") { const src = q("." + k + " img").getAttribute("src"); if (src) e.style.setProperty("--img", `url("${src}")`); } }
    if (st) dress(e, st);
  }
  drawLayers(box, g);
  box.style.setProperty("--fxk", { s: 1.6, f: .55 }[g.fxSpeed] || 1);
  box.style.setProperty("--logo", Math.max(6, Math.min(26, +g.logoSize || 14)));
  if (g.card) { q(".slate strong").textContent = g.card.text; q(".slate time").dataset.until = g.card.until || ""; }
  drawTitle(q(".ttl"), g);
  on(".lt", g.lt); on(".slate", g.card); on(".black", g.black);
  const tag = { live: "مباشر", off: "غير مباشر", rec: "مسجّل" }[g.tag] || "";
  if (tag) { q(".tag").textContent = tag; q(".tag").dataset.k = g.tag; }
  q(".occ").textContent = g.occ || ""; on(".occ", g.occOn && g.occ);
  on(".tag", tag); on(".clock", g.clock); on(".bar", g.bar && g.bar.on);
  box.dataset.bar = g.bar && g.bar.on ? "1" : ""; box.dataset.size = g.bar && ["s", "l"].includes(g.bar.size) ? g.bar.size : "m";
  if (g.bar && g.bar.on) {
    const p = q(".bar p"), end = q(".top").offsetWidth, key = JSON.stringify([g.bar, g.barS, end, box.clientWidth]);
    q(".bar div").style.marginLeft = end + "px"; // مكان الساعة والعلامة محجوز
    q(".bar b").textContent = g.bar.label; q(".bar b").hidden = !g.bar.label;
    if (p.dataset.key !== key) { p.dataset.key = key; p.textContent = g.bar.text; runBar(p, g.bar.move, g.barS && g.barS.speed); }
  }
  const S = g.barS, hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c : d), set = (n, v) => (S ? box.style.setProperty(n, v) : box.style.removeProperty(n));
  set("--bh", S && S.h + "cqh"); set("--fs", S && (S.fs || S.h * .307) + "cqw"); set("--by", S && (S.y || 0) + "cqh"); set("--nw", S && (S.nw || 38) + "cqw");
  set("--bbg", S && hex(S.bg, "#12161c") + Math.round((S.op === undefined ? 100 : S.op) * 2.55).toString(16).padStart(2, "0")); set("--bfg", S && hex(S.fg, "#ffffff")); set("--nb", S && hex(S.nb, "var(--brand)")); set("--nf", S && hex(S.nf, "#12161c"));
  tickClocks();
}
const HOME = { l1: [".cl", 0], tag: [".cl", 1], l3: [".cr > div", 0], l2: [".cr > div", 1], occ: [".cr", 1], clock: [".top", 0], lt: null };
function dress(e, s) { // المكان والحجم والشكل
  const y = e.style, C = c => (/^#[0-9a-f]{6}$/i.test(c || "") ? c : "");
  y.left = s.x + "%"; y.top = s.y + "%"; y.rotate = s.rot ? s.rot + "deg" : ""; y.setProperty("--op", (s.op === undefined ? 100 : s.op) / 100);
  if (s.fs !== undefined) { y.setProperty("--fsz", s.fs); y.color = C(s.color); y.background = C(s.bg); } else { y.width = s.w + "%"; e.dataset.shape = s.shape || "o"; y.setProperty("--bw", s.bw || 0); y.setProperty("--bc", C(s.bc) || "#ffffff"); y.setProperty("--fill", C(s.fill) || "transparent"); e.classList.toggle("sh", !!s.sh); }
}
/* تقسيم الشاشة: كل خانة x, y, عرض, طول. "@" = المصدر الأساسي، اللي صوته بيطلع */
const SPLITS = {
  h2: { n: "نص ونص", c: [[50, 0, 50, 100], [0, 0, 50, 100]] },
  bs: { n: "كبير وجنبه صغير", c: [[30, 0, 70, 100], [0, 0, 30, 100]] },
  pip: { n: "صورة في الركن", c: [[0, 0, 100, 100], [3, 65, 27, 30]] },
  b2: { n: "كبير واتنين", c: [[34, 0, 66, 100], [0, 0, 34, 50], [0, 50, 34, 50]] },
  v3: { n: "تلاتة", c: [[66.66, 0, 33.34, 100], [33.33, 0, 33.33, 100], [0, 0, 33.33, 100]] },
  q4: { n: "أربعة", c: [[50, 0, 50, 50], [0, 0, 50, 50], [50, 50, 50, 50], [0, 50, 50, 50]] },
  s6: { n: "ستة", c: [[66.66, 0, 33.34, 50], [33.33, 0, 33.33, 50], [0, 0, 33.33, 50], [66.66, 50, 33.34, 50], [33.33, 50, 33.33, 50], [0, 50, 33.33, 50]] }
};
function splitRects(g) {
  const S = g.split && SPLITS[g.split.lay]; if (!S) return [];
  const H = 100 - barPct(g), q = Math.max(0, Math.min(3, +g.split.gap || 0)) / 2, v = q * 16 / 9;
  return S.c.map(([x, y, w, h], i) => { if (g.split.lay === "pip") return i ? [x, y * H / 100, w, h * H / 100] : [0, 0, 100, 100]; const l = x > .1 ? q : 0, r = x + w < 99.9 ? q : 0, t = y > .1 ? v : 0, b = y + h < 99.9 ? v : 0; return [x + l, y * H / 100 + t, w - l - r, h * H / 100 - t - b]; });
}
const splitLays = g => { const R = splitRects(g); return R.length ? [{ id: "sp-bg", type: "box", x: 0, y: 0, w: 100, h: 100, bg: g.split.bg }, ...R.map((r, i) => ({ id: "sp-" + i, type: "cam", uid: i ? (g.split.cells || [])[i] || "" : "@", x: r[0], y: r[1], w: r[2], h: r[3], fit: (g.split.fits || [])[i] || "", ...(g.split.lay === "pip" && i ? { bw: .2, bc: "#ffffff" } : {}) }))] : []; };
const camLays = g => [...splitLays(g), ...(g.layers || [])].filter(l => l.type === "cam" && !l.off);
function fitOf(uid, l, page) { // العرض والشاشات بتبان كلها، والكاميرات بتملا الخانة
  if (l.fit) return l.fit; if (uid !== "s-doc" && uid !== "s-screen") return "cover";
  const a = l.w * 16 / (l.h * 9); return uid === "s-doc" && page && a >= page && a < 16 / 9 ? "cover" : "contain";
}
function drawLayers(box, g) {
  const host = box.querySelector(".lays"), list = [...splitLays(g), ...(g.layers || [])].filter(l => !l.off), seen = new Set(list.map(l => l.id));
  for (const e of [...host.children]) if (!seen.has(e.dataset.id) && !e.dataset.bye) { e.dataset.bye = "1"; e.classList.remove("on"); setTimeout(() => { if (e.dataset.bye) e.remove(); }, 600); }
  list.forEach((l, i) => {
    let e = [...host.children].find(x => x.dataset.id === l.id);
    if (!e) { e = document.createElement("i"); e.className = "logo lay free"; e.dataset.id = l.id; e.dataset.type = l.type; e.append(document.createElement("em")); if (l.type === "img") e.firstChild.append(new Image(), document.createElement("u")); if (l.type === "timer") e.firstChild.append(document.createElement("time")); host.append(e); void e.offsetWidth; }
    delete e.dataset.bye; e.style.zIndex = i + 1; e.dataset.fx = FX.includes(l.fx) ? l.fx : "none"; const em = e.firstChild;
    dress(e, l);
    if (l.type === "img") { const src = (g.assets || {})[l.a] || "", im = em.querySelector("img"); if (/^data:image\/[\w.+-]+;base64,[\w+/=]+$/.test(src) && im.getAttribute("src") !== src) { im.alt = ""; im.src = src; e.style.setProperty("--img", `url("${src}")`); } }
    if (l.type === "text" && em.textContent !== l.text) em.textContent = l.text;
    if (l.type === "text" || l.type === "timer") em.style.fontWeight = l.bold ? 700 : 400;
    if (l.type === "timer") em.firstChild.dataset.until = l.until || "";
    if (l.type === "box" || l.type === "cam") em.style.height = l.h + "cqh";
    if (l.type === "box") em.style.background = /^#[0-9a-f]{6}$/i.test(l.bg) ? l.bg : "#12161c";
    if (l.type === "cam" && box.vidFor) box.vidFor(em, l);
    e.classList.add("on");
  });
}
function drawTitle(box, g) {
  const t = g.title; box.classList.toggle("on", !!t);
  if (!t) { if (box.dataset.id) { box.dataset.id = ""; setTimeout(() => { if (!box.dataset.id) box.replaceChildren(); }, 1600); } return; }
  if (box.dataset.id === String(t.id)) return;
  box.dataset.id = t.id; box.dataset.bg = t.bg === "cam" ? "cam" : "solid"; box.style.setProperty("--p1", t.p1 + "s"); box.style.setProperty("--roll", (t.roll || 0) + "s");
  const mk = (c, txt) => { const e = document.createElement("div"); e.className = c; if (txt) e.textContent = txt; return e; };
  const pics = list => { const d = mk("pics"); for (const src of list) if (/^data:image\//.test(src)) { const im = new Image(); im.src = src; im.alt = ""; d.append(im); } return d; };
  const crew = c => { const d = mk("job"); d.append(mk("cr-role", c.r), ...c.n.map(n => mk("cr-name", n))); return d; };
  const page = (c, ...k) => { const d = mk("page " + c); d.append(...k.filter(Boolean)); return d; }, line = () => mk("rule");
  const kids = [mk("glow a"), mk("glow b")];
  if (t.k === "in") {
    kids.push(page("p1" + (t.crew.length ? " go" : ""), pics([g.logo3, g.logo, g.logo2]), t.church && mk("church", t.church), line(), t.head && mk("head", t.head), t.sub && mk("sub", t.sub)));
    if (t.crew.length) { const d = page("p2", ...t.crew.map(crew)); d.dataset.many = t.crew.length > 3 || t.crew.reduce((a, c) => a + c.n.length, 0) > 7 ? "1" : ""; kids.push(d); }
  } else {
    kids.push(page("p1 go", pics([g.logo]), t.endPre && mk("sub", t.endPre), mk("church", t.endWho), line(), t.sub && mk("head", t.sub)));
    if (t.roll) { const d = mk("roll"); d.append(...t.crew.map(crew)); kids.push(d); }
    kids.push(page("p3", pics([g.logo3, g.logo, g.logo2]), mk("church", t.thanks), line(), t.church && mk("head", t.church)));
  }
  box.replaceChildren(...kids);
}
function runBar(p, move, speed) { // العربي بيتحرك من الشمال لليمين
  p.style.animation = "none"; p.style.fontSize = ""; p.classList.toggle("fixed", !move);
  const W = p.parentNode.clientWidth, w = p.scrollWidth;
  if (!move && W && w > W * .94) { // الثابت الطويل يصغر شوية، ولو لسه مش مكفي يتحرك
    const k = W * .94 / w;
    if (k > .7) p.style.fontSize = k + "em"; else { move = true; p.classList.remove("fixed"); }
  }
  if (!move || !W) { if (move) p.dataset.key = ""; return; }
  p.style.setProperty("--from", -w + "px"); p.style.setProperty("--to", W + "px"); void p.offsetWidth;
  p.style.animation = `crawl ${((w + W) / (W * .08) / ((+speed || 100) / 100)).toFixed(1)}s linear infinite`;
}
const lazy = (fn, ms) => { // رسايل كتير ورا بعض = رسمة واحدة، ولو الجهاز تقيل يستنى أكتر
  let busy = false, again = false;
  const run = wait => { busy = true; setTimeout(() => { again = false; const a = performance.now(); try { fn(); } finally { setTimeout(() => { busy = false; if (again) run(0); }, Math.min(1500, (performance.now() - a) * 4)); } }, wait); };
  return () => { if (busy) again = true; else run(ms); };
};
const redrawGfx = new Map();                        // يعيد القياس لما المقاس يتغير أو الخط يحمّل
const refit = () => redrawGfx.forEach((g, box) => { const p = box.querySelector(".bar p"); if (p) p.dataset.key = ""; drawGfx(box, g); });
window.addEventListener("resize", refit);
if (document.fonts) document.fonts.addEventListener("loadingdone", refit);
const mmss = ms => { const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = n => String(n).padStart(2, "0"); return (h ? h + ":" : "") + x(m) + ":" + x(t % 60); };
function tickClocks() {
  const now = new Date().toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" });
  for (const D of [document, ...(mvDoc() ? [mvDoc()] : [])]) {
  D.querySelectorAll(".clock").forEach(e => { e.textContent = now; });
  D.querySelectorAll(".slate time, .lay time").forEach(e => { const u = +e.dataset.until; e.hidden = !u; if (u) e.textContent = mmss(u - Date.now()); });
  }
}
const mvDoc = () => { try { return MV.w && !MV.w.closed ? MV.w.document : null; } catch { return null; } };
setInterval(tickClocks, 500);

/* ============================== المخرج ============================== */
const DEFAULT_CUES = ["استعد", "ثبّت الكادر", "كمّل كده", "زووم إن", "زووم أوت", "ظبّط الفوكس",
  "يمين شوية", "شمال شوية", "ارفع شوية", "نزّل شوية", "كادر واسع", "كادر قريب"].map((text, i) => ({ id: "c" + i, text }));
const M = { on: false, key: "", room: "", peer: null, stream: null, ctx: null, src: null, gate: null, meter: null, talking: false, lock: false, live: new Map(), sel: new Set(), air: null, waits: new Map() };
const P = { conn: null, since: 0, live: null };             // شاشة البث
let G = { ...GFX0, ...store.get("gfx", {}), title: null };                 // الجرافيك اللي على الهوا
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
  if (innerWidth >= 960) document.querySelector("[data-tab=p-scr]").click();
  $("m-web").hidden = !!STUDIO || innerWidth < 960 || store.get("webok", false);
  show("v-master");
  M.pvw = null; M.pip = null; if (G.assets) { const use = new Set((G.layers || []).map(l => l.a)); G.assets = Object.fromEntries(Object.entries(G.assets).filter(([k]) => use.has(k))); } AIR.g = snapG(G); AIR.duo = duoOf(); AIR.key = { ...KEY }; $("mix-ms").value = store.get("mix", "300");
  drawGfx($("pgm-gfx"), G); paintGfx();
  renderCams(); renderCues(); paintTalk(); loadClips();
  if (!M.stream) lastLine("مفيش مايك شغال. دوس زرار الكلام عشان نجرب تاني", true);
  keepScreenOn(); stayAlive();
  every(2000, masterTick); every(400, sourceThumbs);
  every(1000, () => { if (DOC.canvas) { const g = DOC.canvas.getContext("2d"); g.drawImage(DOC.canvas, 0, 0, 1, 1, 0, 0, 1, 1); } }); // يفضل يبعت الصفحة الثابتة
  paintSrcTab(); renderMixer(true); paintInputs();
  findCaps(false).then(d => d.forEach(x => { if (caps[x.deviceId].on) startCap(x, true); }));
  listInputs().then(() => { for (const u in INPUTS) if (inputs[u] && inputs[u].on) startInput(u); }).catch(() => {});
  paintTitles(); paintProf(); loadSc(); loadMusic(); loadDoc();
  connectMaster(); studioProgram();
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
  if (conn.metadata && conn.metadata.rc) return rcAccept(conn);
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
      lazyCams();
    } else if (d.t === "ack") gotAck(d.id, uid);
    else if (d.t === "ok") { m.okUntil = Date.now() + 5000; lastLine(`كاميرا ${members[uid].num}: تمام`); renderCams(); setTimeout(renderCams, 5100); }
    else if (d.t === "thumb" && d.b) {
      const c = cards.get(uid), url = URL.createObjectURL(new Blob([d.b], { type: "image/jpeg" }));
      if (!c) return URL.revokeObjectURL(url);
      const prev = c.img.src; c.img.src = url; c.img.hidden = false; if (uid === M.air || uid === M.pvw || uid === M.pip) lazyMons();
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
const layOn = uid => !!AIR.g && camLays(AIR.g).some(l => l.uid === uid);
const pipOn = uid => !!uid && M.pip === uid && !!M.air && M.air !== uid;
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
      pc.setRemoteDescription = x => set({ type: x.type, sdp: boost(x.sdp).replace(/useinbandfec=1/g, "useinbandfec=1;maxaveragebitrate=192000") }).catch(() => set(x));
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
      c.img.src = URL.createObjectURL(b); c.img.hidden = false; lazyMons();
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
    c.n.textContent = { "s-doc": "عرض", "s-screen": "شاشة", "s-video": "فيديو", "s-web": "ويب" }[it.uid] || "سلك " + it.uid.slice(5); c.name.textContent = it.title || it.name;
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
async function openDoc(files, quiet = false) {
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
  await showPage(0); if (!quiet && !M.pvw && M.air !== "s-doc") choose("s-doc");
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
    const was = DOC.ratio; DOC.ratio = t.width < t.height * 1.15 ? +(t.width / t.height).toFixed(3) : 0; if (M.on && was !== DOC.ratio) { if (progUp()) P.conn.send(duoMsg()); renderCams(); }
    const g = docCanvas().getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, 1920, 1080); g.drawImage(t, (1920 - t.width) / 2, (1080 - t.height) / 2);
  } catch { $("d-msg").textContent = "الصفحة دي مافتحتش."; }
}
function paintDoc() {
  const n = DOC.pages.length;
  $("d-ctl").hidden = !n; $("d-count").textContent = n ? `${DOC.n + 1} من ${n}` : "";
  $("d-prev").disabled = DOC.n === 0; $("d-next").disabled = DOC.n >= n - 1;
  [...$("d-strip").children].forEach((b, i) => { b.setAttribute("aria-current", String(i === DOC.n)); if (i === DOC.n) b.scrollIntoView({ block: "nearest", inline: "nearest" }); });
}
$("d-file").onchange = e => { const f = [...e.target.files]; e.target.value = ""; if (f.length) { openDoc(f); idb(s => s.put(f, "doc:" + PROF.cur)).catch(() => {}); } };
$("d-prev").onclick = () => showPage(DOC.n - 1);
$("d-next").onclick = () => showPage(DOC.n + 1);
$("d-close").onclick = keep => { if (keep !== true) idb(s => s.delete("doc:" + PROF.cur)).catch(() => {}); DOC.job++; DOC.pages = []; DOC.pdf = null; DOC.canvas = null; $("d-strip").replaceChildren(); removeSource("s-doc"); paintDoc(); };

/* شاشة أو نافذة (PowerPoint بحركاته) */
$("x-screen").onclick = async () => {
  if (S.items.has("s-screen")) { removeSource("s-screen"); return paintSrcTab(); }
  try {
    if (STUDIO && !(await pickScreen())) return;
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
    if (ask) $("c-msg").textContent = e.name === "NotAllowedError" ? "اسمح بالكاميرا من علامة القفل جنب اللينك." : e.name === "NotFoundError" ? "مفيش كارت كابتشر أو كاميرا متوصلين." : "الكارت مشغول. شيله من أي برنامج تاني وجرّب.";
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
  } catch { if (!quiet) $("c-msg").textContent = "الكارت مافتحش. لو شغال في برنامج تاني، اقفله هناك الأول."; }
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
  $("y-msg").textContent = "";
  try { await openVideo(f, pdf_name(f.name)); if (M.air !== "s-video") choose("s-video"); } catch { $("y-msg").textContent = "الفيديو ده مش مدعوم. جرّب MP4."; }
  paintSrcTab();
};
async function openVideo(f, title) {
  removeSource("s-video"); if (VID.src) URL.revokeObjectURL(VID.src);
  VID.src = URL.createObjectURL(f); VID.loop = $("y-loop").checked; VID.playbackRate = 1; $("y-rate").value = "1";
  await new Promise((ok, no) => { VID.onloadeddata = ok; VID.onerror = no; });
  VID.muted = true; await VID.play(); VID.pause(); VID.currentTime = 0; VID.muted = false; VID.volume = 0;
  addSource("s-video", "الفيديو", VID.captureStream(), { el: VID }); S.items.get("s-video").title = title;
  paintSrcTab();
}
$("y-rate").onchange = e => { VID.playbackRate = +e.target.value; };
$("y-play").onclick = () => { VID.paused ? VID.play() : VID.pause(); };
$("y-back").onclick = () => { VID.currentTime = 0; };
$("y-loop").onchange = e => { VID.loop = e.target.checked; };
$("y-close").onclick = () => { VID.pause(); removeSource("s-video"); paintSrcTab(); };
["play", "pause", "ended", "timeupdate"].forEach(n => VID.addEventListener(n, () => { $("y-play").textContent = VID.paused ? "شغّل" : "وقّف"; $("y-left").textContent = VID.duration ? "فاضل " + mmss((VID.duration - VID.currentTime) * 1000) : ""; }));
function paintSrcTab() {
  $("x-screen").textContent = S.items.has("s-screen") ? "وقّف مشاركة الشاشة" : "شارك شاشة أو نافذة";
  $("y-ctl").hidden = !S.items.has("s-video"); paintKey();
  const list = [...[...S.items.values()].filter(i => !i.audioOnly).map(i => i.uid), ...Object.keys(members).filter(u => M.live.has(u))], sel = $("pip-cam");
  sel.replaceChildren(new Option(list.length ? "اختار المصدر التاني" : "مفيش مصادر شغالة", ""), ...list.map(u => new Option(members[u] ? label(u) + " " + members[u].name : S.items.get(u).title || label(u), u)));
  sel.value = list.includes(DUO.uid) ? DUO.uid : ""; $("pip-lay").value = DUO.lay; $("pip-sz").value = DUO.sz; $("pip-sz").disabled = DUO.lay === "h";
  const on = !!DUO.on; $("pip-on").disabled = !on && !sel.value; $("pip-on").setAttribute("aria-pressed", String(on)); $("pip-on").textContent = on ? "رجّع مصدر واحد" : "اعرضهم مع بعض";
}
/* المصدر التاني جنب اللي على الهوا: PDF مع كاميرا، فيديو مع كاميرا، أو أي اتنين */
const DUO = { uid: "", lay: "r", sz: 34, box: null, ...store.get("duo", {}), on: false };
function sendPip() { store.set("duo", DUO); if (!PREP || !AIR.duo) pushDuo(); renderCams(); if (!$("p-src").hidden) paintSrcTab(); }
$("pip-cam").onchange = e => { DUO.uid = e.target.value; if (!DUO.uid) DUO.on = false; sendPip(); };
$("pip-lay").onchange = e => { DUO.lay = e.target.value; DUO.box = null; DUO.sz = DUO.lay[0] === "c" ? 27 : 34; sendPip(); };
$("pip-sz").oninput = e => { DUO.sz = +e.target.value; DUO.box = null; sendPip(); };
$("pip-on").onclick = () => { ED.mark(); DUO.on = !DUO.on; if (DUO.on && pvwUid() === DUO.uid) lastLine("حط كاميرا أو فيديو في المعاينة، والمصدر ده يظهر جنبه"); sendPip(); };

/* ---------- الكروما: مصدر خلفيته خضرا أو زرقا يتركّب فوق اللي على الهوا ---------- */
let KEY = { uid: "", on: false, color: "#00b140", sim: 18, smooth: 8, sz: 100, pos: "c", ...store.get("chroma", {}) }; KEY.on = false;
const keyOn = uid => !!AIR.key && AIR.key.on && AIR.key.uid === uid && !!uid;
function sendKey() { store.set("chroma", KEY); if (!PREP || !AIR.key) pushKey(); renderCams(); paintKey(); }
function paintKey() {
  const list = [...Object.keys(members).filter(u => M.live.has(u)), ...[...S.items.values()].filter(i => !i.audioOnly).map(i => i.uid)], sel = $("k-src");
  sel.replaceChildren(new Option("اختار المصدر", ""), ...list.map(u => new Option(members[u] ? label(u) + " " + members[u].name : S.items.get(u).title || label(u), u)));
  sel.value = list.includes(KEY.uid) ? KEY.uid : "";
  if (KEY.on && !list.includes(KEY.uid)) { KEY.on = false; sendKey(); if (AIR.key && AIR.key.on) pushKey(); return; }
  $("k-on").setAttribute("aria-pressed", String(KEY.on)); $("k-on").textContent = KEY.on ? "شيل الكروما" : "ركّب الكروما"; $("k-on").disabled = !sel.value;
  $("k-sz").value = KEY.sz; $("k-pos").value = KEY.pos; $("k-color").value = KEY.color; $("k-sim").value = KEY.sim; $("k-smooth").value = KEY.smooth;
}
$("k-src").onchange = e => { KEY.uid = e.target.value; sendKey(); };
$("k-on").onclick = () => { KEY.on = !KEY.on; ED.mark(); if (KEY.on && pvwUid() === KEY.uid) lastLine("حط صورة أو كاميرا تانية في المعاينة عشان تبقى الخلفية"); sendKey(); };
$("k-color").oninput = e => { KEY.color = e.target.value; sendKey(); };
$("k-green").onclick = () => { KEY.color = "#00b140"; sendKey(); };
$("k-blue").onclick = () => { KEY.color = "#0047bb"; sendKey(); };
$("k-sz").oninput = e => { KEY.box = null; KEY.sz = +e.target.value; sendKey(); };
$("k-pos").onchange = e => { KEY.box = null; KEY.pos = e.target.value; sendKey(); };
$("k-sim").oninput = e => { KEY.sim = +e.target.value; sendKey(); };
$("k-smooth").oninput = e => { KEY.smooth = +e.target.value; sendKey(); };

/* ---------- التجهيز: التعديل بيظهر في المعاينة، وبيطلع على الهوا لما تحوّل ---------- */
const AIR = { g: null, duo: null, key: null };               // اللي على الهوا فعلاً. G و DUO و KEY = اللي بيتجهّز
let PREP = store.get("prep", true);
const NOW = ["title", "black", "tag", "tagMode"];             // دول بيطلعوا على طول
const snapG = g => { const { assets, ...o } = g; return { ...structuredClone(o), assets: assets || {} }; };
const same = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
const gDelta = (a, b, skip = []) => { const d = {}; for (const k of new Set([...Object.keys(a), ...Object.keys(b || {})])) if (!skip.includes(k) && (!b || (k === "assets" ? a[k] !== b[k] && !same(Object.keys(a[k] || {}), Object.keys(b[k] || {})) : !same(a[k], b[k])))) d[k] = a[k] === undefined ? null : a[k]; return d; };
let saveT1 = null;
const saveGNow = () => { clearTimeout(saveT1); saveT1 = null; if (!store.set("gfx", G)) lastLine("الصور كتير ومساحة الحفظ خلصت. احذف صور مش محتاجها، وإلا آخر تعديل مش هيتحفظ", true); };
const saveG = () => { if (!saveT1) saveT1 = setTimeout(saveGNow, 400); };
window.addEventListener("pagehide", () => { if (saveT1) saveGNow(); });
function pushG(full) { // بيبعت اللي اتغير بس، عشان السحب يفضل سلس
  if (!progUp()) return;
  if (full) P.sent = null;
  const d = gDelta(AIR.g, P.sent); P.sent = snapG(AIR.g);
  if (Object.keys(d).length) P.conn.send({ t: "gfx", g: d, part: !full });
}
function sendGfx(force) {
  saveG();
  if (!PREP || force === true || !AIR.g) AIR.g = snapG(G); else for (const k of NOW) AIR.g[k] = G[k] && typeof G[k] === "object" ? structuredClone(G[k]) : G[k];
  pushG(); drawGfx($("pgm-gfx"), AIR.g); paintGfx(); if (M.on) { paintPvw(); paintDes(); paintTake(); }
}
const duoOf = () => ({ on: !!DUO.on, uid: DUO.uid, lay: DUO.lay, sz: DUO.sz, box: DUO.box || null });
const duoMsg = () => ({ t: "pip", uid: M.pip || null, lay: (AIR.duo || DUO).lay, sz: (AIR.duo || DUO).sz, box: (AIR.duo || DUO).box || null, page: DOC.ratio || 0 });
function pushDuo() { AIR.duo = duoOf(); M.pip = DUO.on && DUO.uid ? DUO.uid : null; if (progUp()) P.conn.send(duoMsg()); for (const m of M.live.values()) ping(m); }
function pushKey() { AIR.key = { ...KEY }; if (progUp()) P.conn.send({ t: "key", k: KEY }); for (const m of M.live.values()) ping(m); }
const dirty = () => !!AIR.g && (Object.keys(gDelta(G, AIR.g, NOW)).length > 0 || !same(duoOf(), AIR.duo || duoOf()) || !same({ ...KEY }, AIR.key || { ...KEY }));
function pushAll() { sendGfx(true); if (!same(duoOf(), AIR.duo)) pushDuo(); if (!same({ ...KEY }, AIR.key)) pushKey(); renderCams(); }
const pvwUid = () => M.pvw || M.air;
$("pgm-gfx").vidFor = (em, l) => camTile(() => M.air)(em, l);                          // مفيش كاميرا في المعاينة؟ بنجهّز فوق اللي على الهوا
function paintTake() {
  const src = !!M.pvw && M.pvw !== M.air && avail(M.pvw), d = PREP && dirty();
  $("take-cut").disabled = !(src || d || TR.on); $("take-mix").disabled = !(src || d || TR.on) || !!TR.auto; for (const b of TR.bars()) b.disabled = !!TR.auto; trSync(); lazyMulti(); lazyRc();
  $("m-mon").classList.toggle("dirty", d); $("pvw-dirty").hidden = !d; $("pvw-drop").hidden = !d;
}
$("m-prep").checked = PREP;
$("m-prep").onchange = e => { PREP = e.target.checked; store.set("prep", PREP); if (!PREP) pushAll(); paintTake(); };
$("pvw-drop").onclick = () => { // ارجع للي على الهوا
  ED.mark(); G = { ...snapG(AIR.g), title: G.title, black: G.black, tag: G.tag, tagMode: G.tagMode };
  if (AIR.duo) Object.assign(DUO, structuredClone(AIR.duo)); if (AIR.key) KEY = { ...AIR.key };
  sendGfx(); sendPip(); sendKey();
};

/* ---------- المحرر: امسك أي حاجة في المعاينة واسحبها أو كبّرها ---------- */
const BUILT = { l1: { n: "لوجو الكنيسة", on: "logoOn", has: () => G.logo, d: { x: 3, y: 4.5, w: 11 } }, l3: { n: "صورة الشفيعة", on: "logo3On", has: () => G.logo3, d: { x: 86, y: 4.5, w: 11 } }, l2: { n: "صورة المناسبة", on: "logo2On", has: () => G.logo2, d: { x: 73, y: 4.5, w: 11 } },
  tag: { n: "علامة مباشر", d: { x: 4, y: 27, fs: 2.1 }, vis: () => !!G.tag }, occ: { n: "اسم المناسبة", on: "occOn", has: () => G.occ, d: { x: 80, y: 30, fs: 2.1 } }, clock: { n: "الساعة", on: "clock", d: { x: 3.4, y: 82, fs: 2.3 } },
  lt: { n: "اسم المتكلم", vis: () => !!G.lt, d: { x: 60, y: 74, fs: 3.1 } }, bar: { n: "الشريط", vis: () => !!(G.bar && G.bar.on) } };
const LAYN = { img: "صورة", text: "كلام", box: "مربع لون", cam: "مصدر فيديو", timer: "عداد" };
const layers = () => G.layers || (G.layers = []);
const ED = {
  sel: null, undo: [], redo: [], drag: null,
  state: () => JSON.stringify({ pos: G.pos || {}, layers: G.layers || [], barS: G.barS || null, split: G.split || null, bar: G.bar, lt: G.lt, on: Object.fromEntries(Object.values(BUILT).filter(b => b.on).map(b => [b.on, G[b.on]])), duo: duoOf(), key: KEY }),
  mark() { const s = ED.state(); if (ED.undo[ED.undo.length - 1] !== s) { ED.undo.push(s); if (ED.undo.length > 60) ED.undo.shift(); } ED.redo = []; },
  back(from, to) { if (!from.length) return; to.push(ED.state()); const s = JSON.parse(from.pop()); G.pos = s.pos; G.layers = s.layers; G.barS = s.barS; G.split = s.split; G.bar = s.bar; G.lt = s.lt; Object.assign(G, s.on); Object.assign(DUO, s.duo); KEY = s.key; ED.sel = null; sendGfx(); sendPip(); sendKey(); }
};
const layOf = k => layers().find(l => l.id === k);
const keysOn = () => [...(G.layers || []).filter(l => !l.off).map(l => l.id), ...(DUO.on && DUO.uid ? ["duo"] : []), ...(KEY.on ? ["key"] : []), ...Object.keys(BUILT).filter(k => { const b = BUILT[k]; return b.vis ? b.vis() : G[b.on] && (!b.has || b.has()); })];
const elOf = k => $("pvw-gfx").querySelector(BUILT[k] ? "." + k : `[data-id="${k}"]`);
function rectOf(k) { // بالنسبة المئوية من الشاشة
  if (k === "duo") { const r = duoRects({ ...DUO, page: DOC.ratio || 0 }, pvwUid(), barPct(G)); return r.b.slice(0, 4); }
  if (k === "key") return keyBox(KEY, barPct(G)) || [0, 0, 100, 100];
  const e = elOf(k), b = $("pvw-gfx").getBoundingClientRect(); if (!e || !b.width) return null;
  const l = e.offsetWidth ? e : null; if (!l) return null;
  let x = 0, y = 0; for (let p = l; p && p !== $("pvw-gfx"); p = p.offsetParent) { x += p.offsetLeft; y += p.offsetTop; }
  return [x / b.width * 100, y / b.height * 100, l.offsetWidth / b.width * 100, l.offsetHeight / b.height * 100];
}
function stOf(k) { // مكان التعديلات بتاعة العنصر. أول لمسة بتثبّت مكانه الحالي
  if (layOf(k)) return layOf(k);
  if (k === "bar") return G.barS || (G.barS = { h: barPct(G) || 7, y: 0 });
  if (k === "duo") return DUO.box ? DUO : Object.assign(DUO, { box: rectOf("duo") });
  if (k === "key") return KEY.box ? KEY : Object.assign(KEY, { box: rectOf("key") });
  const p = G.pos || (G.pos = {}); if (p[k]) return p[k];
  const r = rectOf(k), d = BUILT[k].d; p[k] = r ? { x: r[0], y: r[1], ...(d.w ? { w: r[2] } : { fs: k === "occ" || k === "tag" ? 2.1 : k === "clock" ? 2.3 : 3.1 }) } : { ...d };
  return p[k];
}
const nameOf = k => (BUILT[k] ? BUILT[k].n : k === "duo" ? "المصدر التاني" : k === "key" ? "الكروما" : (l => (l ? l.type === "text" ? (l.text || "كلام").split("\n")[0].slice(0, 24) : l.type === "cam" ? srcName(l.uid) : LAYN[l.type] : ""))(layOf(k)));
const srcName = u => (members[u] ? label(u) + " " + members[u].name : S.items.has(u) ? S.items.get(u).title || label(u) : "مصدر فيديو");
function changed(k) { if (k === "duo") sendPip(); else if (k === "key") sendKey(); else sendGfx(); paintSel(); }
function pick(k, quiet) { ED.sel = k; paintSel(); paintDes(true); if (k && !quiet) document.querySelector("[data-tab=p-des]").click(); }
function paintSel() {
  const box = $("ed-box"), r = ED.sel && keysOn().includes(ED.sel) && rectOf(ED.sel);
  box.hidden = !r; if (!r) return;
  const s = layOf(ED.sel) || (G.pos || {})[ED.sel] || {};
  Object.assign(box.style, { left: r[0] + "%", top: r[1] + "%", width: r[2] + "%", height: r[3] + "%", rotate: (s.rot || 0) + "deg" }); $("ed-name").textContent = nameOf(ED.sel);
  box.dataset.k = ED.sel === "bar" ? "bar" : "";
}
const edAt = e => { const b = $("ed").getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 100, (e.clientY - b.top) / b.height * 100]; };
const hit = (x, y) => keysOn().reverse().find(k => { if (layOf(k) && layOf(k).lock) return false; const r = rectOf(k); return r && x >= r[0] - .6 && x <= r[0] + r[2] + .6 && y >= r[1] - .8 && y <= r[1] + r[3] + .8; });
$("ed").addEventListener("pointerdown", e => {
  if (e.button || MUSIC.tryT) return;
  const [x, y] = edAt(e), grip = e.target.dataset.h, k = grip ? ED.sel : hit(x, y);
  if (!k) { const i = splitRects(G).findLastIndex(r => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]); pick(null, true); if (i >= 0) { SP.cur = i; paintScr(true); } return; }
  e.preventDefault(); if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (k !== ED.sel) pick(k);
  const r = rectOf(k); ED.drag = { k, grip, x, y, r, st: null, moved: false }; $("ed").setPointerCapture(e.pointerId);
});
const near = (v, list) => list.find(t => Math.abs(v - t) < 1);
$("ed").addEventListener("pointermove", e => {
  const D = ED.drag; if (!D) { const [x, y] = edAt(e); $("ed").style.cursor = e.target.dataset.h ? "" : hit(x, y) ? "move" : ""; return; }
  const [x, y] = edAt(e), dx = x - D.x, dy = y - D.y;
  if (!D.moved) { if (Math.hypot(dx, dy) < .5) return; ED.mark(); D.moved = true; D.st = stOf(D.k); D.was = JSON.parse(JSON.stringify(D.st)); }
  const s = D.st, [x0, y0, w0, h0] = D.r; let gx = null, gy = null;
  if (D.k === "bar") { if (D.grip) s.h = Math.max(3.5, Math.min(22, h0 - dy)); else s.y = Math.max(0, Math.min(100 - h0, 100 - h0 - (y0 + dy))); if (s.y < 1.2) s.y = 0; }
  else if (!D.grip) {
    let nx = x0 + dx, ny = y0 + dy;
    if (!e.altKey) { // بيلزق على النص والحواف. Alt بيلغي اللزق
      for (const [o, t] of [[0, 3], [0, 0], [w0 / 2, 50], [w0, 97], [w0, 100]]) if (Math.abs(nx + o - t) < .9) { nx = t - o; gx = t; break; }
      for (const [o, t] of [[0, 4.5], [0, 0], [h0 / 2, 50], [h0, 95.5], [h0, 100]]) if (Math.abs(ny + o - t) < 1.3) { ny = t - o; gy = t; break; }
    }
    if (s.box) s.box = [nx, ny, s.box[2], s.box[3]]; else { s.x = nx; s.y = ny; }
  } else {
    const L = D.grip.includes("l"), U = D.grip.includes("t"), k = Math.max(.08, 1 + (Math.abs(dx) > Math.abs(dy) * 9 / 16 ? (L ? -dx : dx) / w0 : (U ? -dy : dy) / h0)), free = (s.type === "box" || s.type === "cam" || s.box) && !e.shiftKey;
    let w, h;
    if (free) { w = Math.max(3, w0 + (L ? -dx : dx)); h = Math.max(3, h0 + (U ? -dy : dy)); } else { w = Math.max(2, w0 * k); h = h0 * w / w0; }
    const nx = L ? x0 + w0 - w : x0, ny = U ? y0 + h0 - h : y0;
    if (s.box) s.box = [nx, ny, w, h]; else { s.x = nx; s.y = ny; if (s.fs !== undefined) s.fs = Math.max(.8, Math.min(24, D.was.fs * w / w0)); else { s.w = w; if (s.h !== undefined) s.h = h; } }
  }
  $("ed-gx").hidden = gx === null; $("ed-gy").hidden = gy === null; $("ed-gx").style.left = gx + "%"; $("ed-gy").style.top = gy + "%";
  if (!D.raf) D.raf = requestAnimationFrame(() => { D.raf = 0; changed(D.k); });
});
const dropDrag = () => { const D = ED.drag; ED.drag = null; $("ed-gx").hidden = $("ed-gy").hidden = true; if (D && D.moved) { cancelAnimationFrame(D.raf); changed(D.k); paintDes(true); } };
["pointerup", "pointercancel"].forEach(n => $("ed").addEventListener(n, dropDrag));
$("ed").addEventListener("dblclick", () => { if (ED.sel) { const i = $("ds-props").querySelector("textarea, input"); if (i) i.focus(); } });

function delSel() {
  const k = ED.sel; if (!k) return; ED.mark();
  if (layOf(k)) G.layers = layers().filter(l => l.id !== k); else if (k === "duo") DUO.on = false; else if (k === "key") KEY.on = false; else if (k === "bar") G.bar = { ...G.bar, on: false }; else if (k === "lt") G.lt = null; else if (BUILT[k].on) G[BUILT[k].on] = false; else if (k === "tag") { G.tagMode = "none"; G.tag = ""; }
  pick(null, true); changed(k);
}
function nudge(dx, dy) { const k = ED.sel, l = k && layOf(k); if (!k || (l && l.lock)) return; ED.mark(); const s = stOf(k); if (k === "bar") s.y = Math.max(0, (s.y || 0) - dy); else if (s.box) s.box = [s.box[0] + dx, s.box[1] + dy, s.box[2], s.box[3]]; else { s.x += dx; s.y += dy; } changed(k); paintDes(true); }

/* إضافة طبقات */
const addLayer = o => { ED.mark(); const l = { id: "y" + randomCode(7), fx: "none", ...o }; G.layers = [...layers(), l]; sendGfx(); pick(l.id); return l; };
const readPic = async (f, max = 960) => {
  const url = URL.createObjectURL(f), im = new Image(); im.src = url; await im.decode();
  const k = Math.min(1, max / Math.max(im.width || 480, im.height || 480)), cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round((im.width || 480) * k)); cv.height = Math.max(1, Math.round((im.height || 480) * k));
  cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url); return { src: cv.toDataURL("image/webp", .9), ar: cv.width / cv.height };
};
$("ds-img").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try { const p = await readPic(f), id = "a" + randomCode(7); G.assets = { ...(G.assets || {}), [id]: p.src }; addLayer({ type: "img", a: id, x: 38, y: 30, w: Math.min(24, 40 * p.ar * 9 / 16) }); $("ds-msg").textContent = ""; }
  catch { $("ds-msg").textContent = "الصورة دي مافتحتش. جرّب PNG أو JPG."; }
};
$("ds-text").onclick = () => addLayer({ type: "text", text: "اكتب هنا", x: 36, y: 44, fs: 4, color: "#ffffff", bg: "", bold: true });
$("ds-box").onclick = () => addLayer({ type: "box", x: 30, y: 35, w: 40, h: 30, bg: "#12161c", op: 80 });
$("ds-timer").onclick = () => addLayer({ type: "timer", min: 5, until: Date.now() + 300000, x: 42, y: 42, fs: 6, color: "#ffffff", bg: "#12161c", bold: true });
$("ds-cam").onclick = () => { const u = [...Object.keys(members).filter(x => M.live.has(x)), ...[...S.items.values()].filter(i => !i.audioOnly).map(i => i.uid)].find(x => x !== pvwUid()); if (!u) { $("ds-msg").textContent = "شغّل كاميرا أو مصدر تاني الأول."; return; } $("ds-msg").textContent = ""; addLayer({ type: "cam", uid: u, x: 66, y: 8, w: 30, h: 30, bw: .2, bc: "#ffffff" }); };
$("ds-undo").onclick = () => ED.back(ED.undo, ED.redo); $("ds-redo").onclick = () => ED.back(ED.redo, ED.undo);

/* خصائص العنصر المختار */
const SHAPES = [["o", "زي ما هي"], ["c", "دايرة"], ["r", "حواف ناعمة"], ["s", "مربع"]], FXN = [["none", "ثابت"], ["flip", "لفة كل شوية"], ["float", "طافي بهدوء"], ["shine", "لمعة"], ["pulse", "نبض ونور"], ["swing", "بيتمرجح"], ["all", "لفة ولمعة وطفو"]];
const picProps = [["w", "الحجم", "n", 2, 100, .5], ["shape", "الشكل", "s", SHAPES], ["bw", "سُمك الإطار", "n", 0, 2, .05], ["bc", "لون الإطار", "c"], ["fill", "لون ورا الصورة", "cx"], ["sh", "ضل", "b"]], textProps = [["fs", "حجم الخط", "n", .8, 24, .1], ["color", "لون الكلام", "c"], ["bg", "الخلفية", "cx"]];
const tail = [["op", "الشفافية", "n", 5, 100, 1], ["rot", "الميل", "n", -180, 180, 1]], xy = [["x", "يمين وشمال", "n", -20, 110, .1], ["y", "فوق وتحت", "n", -20, 110, .1]];
const propsOf = k => {
  const l = layOf(k);
  if (k === "bar") return [["h", "ارتفاع الشريط", "n", 3.5, 22, .1], ["fs", "حجم الخط", "n", 1, 8, .05], ["y", "المسافة من تحت", "n", 0, 90, .5], ["bg", "لون الشريط", "c"], ["op", "شفافية الشريط", "n", 0, 100, 1], ["fg", "لون الكلام", "c"], ["nb", "لون خلفية الاسم", "c"], ["nf", "لون الاسم", "c"], ["nw", "أقصى عرض للاسم", "n", 10, 70, 1], ["speed", "سرعة الحركة", "n", 30, 300, 5]];
  if (k === "duo" || k === "key") return [["box.0", "يمين وشمال", "n", -20, 100, .5], ["box.1", "فوق وتحت", "n", -20, 100, .5], ["box.2", "العرض", "n", 5, 120, .5], ["box.3", "الطول", "n", 5, 120, .5]];
  if (!l) return BUILT[k].d.w ? [...picProps, ...xy, ...tail] : [...textProps, ...xy, ...tail];
  return { img: [...picProps, ["fx", "الحركة", "s", FXN], ...xy, ...tail], text: [["text", "الكلام", "t"], ...textProps, ["bold", "خط تقيل", "b"], ["fx", "الحركة", "s", FXN.filter(f => !["shine", "all"].includes(f[0]))], ...xy, ...tail], timer: [["min", "الدقايق", "n", 1, 180, 1], ...textProps, ...xy, ...tail],
    box: [["bg", "اللون", "c"], ["w", "العرض", "n", 1, 100, .5], ["h", "الطول", "n", 1, 100, .5], ["shape", "الشكل", "s", SHAPES.slice(0, 3)], ...xy, ...tail], cam: [["uid", "المصدر", "u"], ["w", "العرض", "n", 5, 100, .5], ["h", "الطول", "n", 5, 100, .5], ["shape", "الشكل", "s", SHAPES.slice(0, 3)], ["bw", "سُمك الإطار", "n", 0, 2, .05], ["bc", "لون الإطار", "c"], ...xy, ["op", "الشفافية", "n", 5, 100, 1]] }[l.type];
};
const DEF = { op: 100, rot: 0, bw: 0, bc: "#ffffff", shape: "o", color: "#ffffff", bg: "#12161c", fg: "#ffffff", nb: "", nf: "#12161c", speed: 100, nw: 38, fx: "none" };
let desSig = "";
function paintDes(force) {
  if ($("p-des").hidden && !force) return;
  const on = keysOn(), rows = [...Object.keys(BUILT).filter(k => on.includes(k) || (BUILT[k].on && (!BUILT[k].has || BUILT[k].has()))), ...(KEY.on ? ["key"] : []), ...(DUO.on && DUO.uid ? ["duo"] : []), ...layers().map(l => l.id).reverse()];
  const sig = JSON.stringify([rows.map(k => [k, nameOf(k), on.includes(k), (layOf(k) || {}).lock]), ED.sel]);
  $("ds-undo").disabled = !ED.undo.length; $("ds-redo").disabled = !ED.redo.length;
  if (sig !== desSig || force) {
    desSig = sig;
    $("ds-list").replaceChildren(...rows.map(k => {
      const li = el("li", k === ED.sel ? "sel" : ""), l = layOf(k), n = el("button", "nm", nameOf(k)), eye = el("button", "key only"), vis = on.includes(k), ic = (b, i, t, f) => { b.innerHTML = icon(i); b.setAttribute("aria-label", t + " " + nameOf(k)); b.title = t; b.onclick = f; return b; };
      n.onclick = () => pick(k, true);
      li.append(n);
      if (l) { const i = layers().indexOf(l), mv = d => { ED.mark(); const a = [...layers()]; a.splice(i, 1); a.splice(i + d, 0, l); G.layers = a; changed(k); paintDes(true); }; const up = ic(el("button", "key only"), "arrow-up", "قدّام", () => mv(1)), dn = ic(el("button", "key only"), "arrow-down", "ورا", () => mv(-1)); up.disabled = i === layers().length - 1; dn.disabled = !i; li.append(up, dn, ic(el("button", "key only" + (l.lock ? " on" : "")), "lock", l.lock ? "فك التثبيت" : "ثبّت", () => { l.lock = !l.lock; changed(k); paintDes(true); })); }
      if (l || (BUILT[k] && BUILT[k].on)) li.append(ic(eye, vis ? "eye" : "eye-off", vis ? "اخفي" : "اظهر", () => { ED.mark(); if (l) l.off = !l.off; else G[BUILT[k].on] = !G[BUILT[k].on]; changed(k); paintDes(true); }));
      return li;
    }));
    $("ds-empty").hidden = rows.length > 0;
    const k = ED.sel && rows.includes(ED.sel) ? ED.sel : null; $("ds-pbox").hidden = !k;
    if (k) {
      $("ds-pname").textContent = nameOf(k); $("ds-reset").hidden = !!layOf(k); $("ds-del").textContent = layOf(k) ? "احذف الطبقة" : "شيله من الصورة";
      const live = layOf(k) || (k === "bar" ? G.barS : k === "duo" ? DUO : k === "key" ? KEY : (G.pos || {})[k]) || {}, r = rectOf(k);
      const seen = { ...(r ? { x: r[0], y: r[1], w: r[2], h: r[3], "box.0": r[0], "box.1": r[1], "box.2": r[2], "box.3": r[3] } : {}), ...(k === "bar" ? { h: barPct(G) || 7, y: 0, fs: { s: 1.75, l: 3 }[(G.bar || {}).size] || 2.15 } : (BUILT[k] || {}).d && BUILT[k].d.fs ? { fs: BUILT[k].d.fs } : {}) };
      const get = p => { const v = p.startsWith("box.") ? live.box && live.box[+p[4]] : live[p]; return v === undefined || v === null ? seen[p] !== undefined && p !== "bg" ? seen[p] : p === "bg" && k !== "bar" && !layOf(k) ? "" : p === "nb" ? G.color : DEF[p] : v; };
      let marked = 0; const put = (p, v) => { if (Date.now() - marked > 1200) ED.mark(); marked = Date.now(); const s = stOf(k); if (p.startsWith("box.")) { s.box = [...s.box]; s.box[+p[4]] = v; } else s[p] = v; if (p === "min") s.until = Date.now() + v * 60000; changed(k); };
      $("ds-props").replaceChildren(...propsOf(k).map(([p, name, t, a, b, c]) => {
        const row = el("div", "pr"), id = "pp-" + p.replace(".", ""), lb = el("label", "", name); lb.htmlFor = id; row.append(lb);
        if (t === "n") { const s = el("input"), n = el("input"), v = +(+get(p)).toFixed(2); s.type = "range"; n.type = "number"; for (const i of [s, n]) { i.min = a; i.max = b; i.step = c; i.value = v; } s.id = id; n.setAttribute("aria-label", name); s.oninput = () => { n.value = s.value; put(p, +s.value); }; n.oninput = () => { if (n.value === "") return; const w = Math.max(a, Math.min(b, +n.value)); s.value = w; put(p, w); }; row.append(s, n); }
        else if (t === "c" || t === "cx") { const i = el("input"), v = get(p); i.type = "color"; i.id = id; i.value = /^#[0-9a-f]{6}$/i.test(v) ? v : "#12161c"; i.oninput = () => { if (ck) ck.checked = true; put(p, i.value); }; let ck = null; if (t === "cx") { ck = el("input"); ck.type = "checkbox"; ck.checked = !!v; ck.setAttribute("aria-label", "شغّل " + name); ck.onchange = () => put(p, ck.checked ? i.value : ""); row.append(ck); } row.append(i); }
        else if (t === "b") { const i = el("input"); i.type = "checkbox"; i.id = id; i.checked = !!get(p); i.onchange = () => put(p, i.checked); row.append(i); }
        else if (t === "s" || t === "u") { const i = el("select"); i.id = id; const o = t === "u" ? [...new Set([live.uid, ...Object.keys(members), ...[...S.items.values()].filter(x => !x.audioOnly).map(x => x.uid)])].map(u => [u, srcName(u)]) : a; i.append(...o.map(([v, n]) => new Option(n, v))); i.value = get(p); i.onchange = () => { put(p, i.value); if (t === "u") paintDes(true); }; row.append(i); }
        else { const i = el("textarea"); i.id = id; i.rows = 2; i.maxLength = 400; i.value = get(p) || ""; i.oninput = () => put(p, i.value); row.className = "pr wide"; row.append(i); }
        return row;
      }));
    }
  } else if (ED.sel && !ED.drag) paintSel();
  paintSel();
}
$("ds-del").onclick = delSel;
$("ds-reset").onclick = () => { const k = ED.sel; ED.mark(); if (k === "bar") G.barS = null; else if (k === "duo") DUO.box = null; else if (k === "key") KEY.box = null; else if (G.pos) { const { [k]: _, ...o } = G.pos; G.pos = o; } changed(k); paintDes(true); };
const bigPvw = on => { $("v-master").classList.toggle("bigpv", on); $("m-bigpv").setAttribute("aria-pressed", String(on)); $("m-bigpv").textContent = on ? "رجّع الحجم" : "كبّر المعاينة"; setTimeout(() => { refit(); paintSel(); paintLive(); }, 60); };
$("m-bigpv").onclick = () => bigPvw(!$("v-master").classList.contains("bigpv"));
window.addEventListener("resize", () => setTimeout(paintSel, 80));

/* ---------- ضبط صورة كل كاميرا: تقريب وألوان ---------- */
const LOOK = store.get("looks", {}), LOOKS = [["z", 100, 300, 100], ["px", -100, 100, 0], ["py", -100, 100, 0], ["b", 50, 170, 100], ["c", 50, 170, 100], ["s", 0, 200, 100]];
const lookUid = () => M.pvw || M.air;
for (const [k, a, b, d] of LOOKS) { const i = $("im-" + k); i.min = a; i.max = b; i.oninput = () => { const u = lookUid(); if (!u) return; LOOK[u] = { ...LOOK[u], [k]: +i.value }; if (+i.value === d) delete LOOK[u][k]; sendLook(); }; }
$("im-flip").onchange = e => { const u = lookUid(); if (!u) return; LOOK[u] = { ...LOOK[u], flip: e.target.checked }; sendLook(); };
$("im-reset").onclick = () => { const u = lookUid(); if (u) { delete LOOK[u]; sendLook(); } };
function sendLook() { store.set("looks", LOOK); if (progUp()) P.conn.send({ t: "look", m: LOOK }); paintLook(); }
function paintLook() {
  const u = lookUid(), l = (u && LOOK[u]) || {};
  for (const [k, , , d] of LOOKS) { const i = $("im-" + k); i.disabled = !u; if (document.activeElement !== i) i.value = l[k] === undefined ? d : l[k]; }
  $("im-flip").checked = !!l.flip; $("im-flip").disabled = $("im-reset").disabled = !u; $("im-who").textContent = u ? srcName(u) : "اختار كاميرا الأول";
  wear($("pvw-live"), l); $("pvw-live").style.transform = l.flip ? "scaleX(-1)" : "";
}

/* ---------- الشاشة: تقسيم، ومين في كل خانة، وإيه اللي يظهر ---------- */
const SP = { cur: 0 }, splitNo = () => (G.split && SPLITS[G.split.lay] ? SPLITS[G.split.lay].c.length : 0);
const inputsOn = () => [...[...S.items.values()].filter(i => !i.audioOnly).map(i => i.uid), ...Object.keys(members).filter(u => M.live.has(u))];
const cellUid = i => (i ? (G.split.cells || [])[i] || "" : pvwUid() || "");
function setMain(u) { M.pvw = u && u !== M.air ? u : null; }
function setCell(i, u) { // لو المصدر موجود في خانة تانية، الاتنين يبدلوا
  const cells = [...(G.split.cells || [])], old = cellUid(i); cells[0] = "";
  for (let k = 0; k < splitNo(); k++) if (k !== i && u && cellUid(k) === u) { if (k) cells[k] = old; else setMain(old); }
  if (i) cells[i] = u; else setMain(u);
  G.split = { ...G.split, cells };
}
function setSplit(id) {
  ED.mark(); const was = G.split || SP.last || {}; if (G.split) SP.last = G.split;
  G.split = id ? { gap: .4, bg: "#0e1013", fits: [], ...was, lay: id, cells: [...(was.cells || [])] } : null; SP.cur = 0;
  if (id) { const n = splitNo(), used = new Set(); for (let i = 0; i < n; i++) { let u = cellUid(i); if (u && (used.has(u) || !avail(u))) u = ""; if (!u) { u = inputsOn().find(x => !used.has(x) && ![...Array(n).keys()].some(k => k > i && cellUid(k) === x)) || ""; if (i) G.split.cells[i] = u; else if (u) setMain(u); } if (u) used.add(u); } const e = [...Array(n).keys()].find(i => !cellUid(i)); if (e !== undefined) SP.cur = e; }
  sendGfx(); targetChanged();
}
function toCell(uid) { // دوسة على كاميرا أو مصدر بتحطه في الخانة المختارة
  ED.mark(); setCell(SP.cur, uid);
  const e = [...Array(splitNo()).keys()].find(i => !cellUid(i)); if (e !== undefined) SP.cur = e;
  sendGfx();
}
const swOn = { bar: () => !!(G.bar && G.bar.on), lt: () => !!G.lt, tag: () => G.tagMode !== "none" };
const spk = store.get("speaker", { n: "", t: "" });
const SHOWS = [["bar", "الشريط الإخباري"], ["lt", "اسم المتحدث"], ["l1", "لوجو الكنيسة"], ["l3", "صورة الشفيعة"], ["l2", "صورة المناسبة"], ["occ", "اسم المناسبة"], ["clock", "الساعة"], ["tag", "علامة مباشر"]];
function toggleShow(k, on) {
  $("sr-msg").textContent = "";
  if (k === "bar") { if (on && !(G.bar && (G.bar.text || G.bar.label))) { $("sr-bar").focus(); $("sr-msg").textContent = "اكتب كلام الشريط الأول."; return paintScr(true); } ED.mark(); G.bar = { ...G.bar, on }; }
  else if (k === "lt") { if (on && !spk.n.trim()) { $("sr-n").focus(); $("sr-msg").textContent = "اكتب اسم المتحدث الأول."; return paintScr(true); } ED.mark(); G.lt = on ? { n: spk.n.trim(), t: spk.t.trim() } : null; }
  else if (k === "tag") { G.tagMode = on ? "auto" : "none"; autoTag(); }
  else if (BUILT[k]) { ED.mark(); G[BUILT[k].on] = on; } else { ED.mark(); layOf(k).off = !on; }
  sendGfx();
}
$("sr-bar").oninput = e => { G.bar = { on: false, label: "", move: true, size: "m", ...G.bar, text: e.target.value }; sendGfx(); };
for (const [id, k] of [["sr-n", "n"], ["sr-t", "t"]]) $(id).oninput = e => { spk[k] = e.target.value; store.set("speaker", spk); if (G.lt && spk.n.trim()) { G.lt = { n: spk.n.trim(), t: spk.t.trim() }; sendGfx(); } };
$("sr-gap").oninput = e => { if (G.split) { G.split = { ...G.split, gap: +e.target.value }; sendGfx(); } };
$("sr-bg").oninput = e => { if (G.split) { G.split = { ...G.split, bg: e.target.value }; sendGfx(); } };
$("sr-more").onclick = () => document.querySelector("[data-tab=p-src]").click();
$("sr-prev").onclick = () => $("d-prev").click(); $("sr-next").onclick = () => $("d-next").click();
$("pgm-note").onclick = () => $("m-full").click();
$("m-webx").onclick = () => { store.set("webok", true); $("m-web").hidden = true; };
const layBtns = () => [["", { n: "شاشة كاملة", c: [[0, 0, 100, 100]] }], ...Object.entries(SPLITS)].map(([id, s]) => {
    const b = el("button", "lay-b"), d = el("div"); b.setAttribute("aria-pressed", String(id === (G.split ? G.split.lay : ""))); b.onclick = () => setSplit(id);
    d.append(...s.c.map((r, i) => { const x = el("i", "", String(i + 1)); Object.assign(x.style, { left: r[0] + "%", top: r[1] + "%", width: r[2] + "%", height: r[3] + "%" }); return x; })); b.append(d, el("span", "", s.n)); return b;
  });
let scrSig = "";
function paintScr(force) {
  const n = splitNo(), list = inputsOn(), act = document.activeElement;
  // الخانات فوق المعاينة
  const cells = n ? splitRects(G) : [];
  $("ed-cells").replaceChildren(...cells.map((r, i) => { const d = el("div", i === SP.cur ? "cur" : ""), u = cellUid(i); Object.assign(d.style, { left: r[0] + "%", top: r[1] + "%", width: r[2] + "%", height: r[3] + "%" }); d.append(el("b", "", String(i + 1))); if (!u || !avail(u)) d.append(el("p", "", i === SP.cur ? "دوس على كاميرا أو مصدر من تحت" : "فاضية")); return d; }));
  if ($("p-scr").hidden) return;
  const lay = G.split ? G.split.lay : "", sig = JSON.stringify([lay, list.map(u => [u, srcName(u)]), [...Array(n || 1).keys()].map(i => cellUid(i)), (G.split || {}).fits, SP.cur, SHOWS.map(([k]) => [swOn[k] ? swOn[k]() : !!G[BUILT[k].on], !BUILT[k].has || !!BUILT[k].has()]), layers().map(l => [l.id, l.off, nameOf(l.id)])]);
  if (act !== $("sr-bar")) $("sr-bar").value = (G.bar && G.bar.text) || ""; if (act !== $("sr-n")) $("sr-n").value = spk.n; if (act !== $("sr-t")) $("sr-t").value = spk.t;
  $("sr-opt").hidden = !n; if (n) { $("sr-gap").value = G.split.gap; $("sr-bg").value = G.split.bg; }
  $("sr-pages").hidden = !DOC.pages.length; $("sr-pn").textContent = DOC.pages.length ? `${DOC.n + 1} من ${DOC.pages.length}` : "";
  if (sig === scrSig && !force) return; scrSig = sig;
  $("sr-lay").replaceChildren(...layBtns());
  $("sr-cells").replaceChildren(...[...Array(n || 1).keys()].map(i => {
    const li = el("li", n && i === SP.cur ? "cur" : ""), b = el("button", "cn", String(i + 1)), s = el("select"), u = cellUid(i);
    b.setAttribute("aria-label", "اختار الخانة " + (i + 1)); b.onclick = () => { SP.cur = i; paintScr(true); };
    s.setAttribute("aria-label", "مصدر الخانة " + (i + 1)); s.append(new Option(list.length ? "اختار مصدر" : "مفيش مصادر شغالة", ""), ...[...new Set([...(u ? [u] : []), ...list])].map(x => new Option(srcName(x), x))); s.value = u;
    s.onchange = () => { SP.cur = i; if (n) { ED.mark(); setCell(i, s.value); } else setMain(s.value); sendGfx(); targetChanged(); };
    li.append(b, s);
    if (n) { const f = el("select", "fit"); f.setAttribute("aria-label", "شكل الصورة في الخانة"); f.append(new Option("تلقائي", ""), new Option("املا الخانة", "cover"), new Option("الصورة كلها", "contain")); f.value = (G.split.fits || [])[i] || ""; f.onchange = () => { ED.mark(); const fits = [...(G.split.fits || [])]; fits[i] = f.value; G.split = { ...G.split, fits }; sendGfx(); }; li.append(f); }
    return li;
  }));
  const rows = SHOWS.map(([k, name]) => [k, name, swOn[k] ? swOn[k]() : !!G[BUILT[k].on], !BUILT[k].has || !!BUILT[k].has()]).concat(layers().map(l => [l.id, nameOf(l.id), !l.off, true])).map(([k, name, on, has]) => {
    const li = el("li"), l = el("label", "sw"), c = el("input"); c.type = "checkbox"; c.checked = on && has; c.disabled = !has; c.onchange = () => toggleShow(k, c.checked); l.append(c, el("span", "", name)); li.append(l);
    if (!has) { const b = el("button", "link", k === "occ" ? "اكتبه" : "اختار صورة"); b.onclick = () => { document.querySelector("[data-tab=p-gfx]").click(); }; li.append(b); }
    else if (on && BUILT[k] ? keysOn().includes(k) : on) { const b = el("button", "link", "ظبط المكان"); b.onclick = () => pick(k); li.append(b); }
    return li;
  });
  $("sr-a").replaceChildren(rows[0]); $("sr-b").replaceChildren(rows[1]); $("sr-shows").replaceChildren(...rows.slice(2));
}

/* ---------- المشاهد: كل مشهد = كاميرا + جرافيك + ترتيب ---------- */
let SC = [], scCur = null, scSure = 0;
const scKey = () => "scenes:" + PROF.cur;
const saveSc = () => idb(s => s.put(SC, scKey())).catch(() => lastLine("المشهد مااتحفظش. مساحة الجهاز مليانة", true));
const loadSc = () => idb(s => s.get(scKey())).then(v => { SC = v || []; scCur = null; paintSc(); }).catch(() => {});
const scData = () => { const g = snapG(G); for (const k of NOW) delete g[k]; return { uid: pvwUid() || null, g, duo: duoOf(), key: { ...KEY } }; };
function openScene(c, go) {
  ED.sel = null; G = { ...GFX0, ...snapG(c.g), title: G.title, black: G.black, tag: G.tag, tagMode: G.tagMode };
  Object.assign(DUO, { box: null }, structuredClone(c.duo)); KEY = { ...KEY, ...c.key }; scCur = c.id;
  if (c.uid && avail(c.uid)) { if (M.air !== c.uid) M.pvw = c.uid; else M.pvw = null; } else if (c.uid) lastLine(`مصدر «${c.name}» مش متصل دلوقتي`, true);
  autoTag(); sendGfx(); sendPip(); sendKey(); targetChanged(); paintSc(); paintDes(true);
  if (go) take(softMs()); else if (!PREP && M.pvw) lastLine("المشهد في المعاينة");
}
function paintSc() {
  $("sc-list").replaceChildren(...SC.map((c, i) => {
    const li = el("li"), b = el("button", "sc" + (c.id === scCur ? " cur" : "") + (c.id === SCA.id ? " air" : "")); b.append(el("b", "", c.name), el("small", "", i < 8 ? "F" + (i + 1) : ""));
    b.onclick = () => openScene(c); b.ondblclick = () => openScene(c, true); b.title = "دوسة: للمعاينة. دوستين: على الهوا"; li.append(b); return li;
  }));
  $("v-master").classList.toggle("nosc", !SC.length); $("sc-empty").hidden = SC.length > 0; const has = SC.some(c => c.id === scCur);
  for (const i of ["sc-upd", "sc-ren", "sc-del"]) $(i).hidden = !has;
}
const SCA = { id: null };
$("sc-add").onclick = () => { $("sc-name").value = ""; $("sc-name").dataset.id = ""; $("h-sc").textContent = "احفظ المعاينة مشهد"; $("d-sc").showModal(); $("sc-name").focus(); };
$("sc-ren").onclick = () => { const c = SC.find(x => x.id === scCur); if (!c) return; $("sc-name").value = c.name; $("sc-name").dataset.id = c.id; $("h-sc").textContent = "غيّر اسم المشهد"; $("d-sc").showModal(); $("sc-name").select(); };
$("sc-form").onsubmit = e => { e.preventDefault(); const n = $("sc-name").value.trim(), id = $("sc-name").dataset.id; if (!n) return; if (id) SC.find(x => x.id === id).name = n; else { const c = { id: randomCode(8), name: n, ...scData() }; SC.push(c); scCur = c.id; } saveSc(); paintSc(); $("d-sc").close(); };
$("sc-upd").onclick = () => { const c = SC.find(x => x.id === scCur); if (!c) return; Object.assign(c, scData()); saveSc(); lastLine(`«${c.name}» اتحدّث باللي في المعاينة`); };
$("sc-del").onclick = () => { if (Date.now() - scSure > 3000) { scSure = Date.now(); return lastLine("دوس تاني عشان تحذف المشهد", true); } scSure = 0; SC = SC.filter(x => x.id !== scCur); scCur = null; saveSc(); paintSc(); lastLine("المشهد اتحذف"); };

/* اختصارات المحرر والمشاهد */
document.addEventListener("keydown", e => {
  if (!M.on || document.querySelector("dialog[open]")) return;
  const f = /^F([1-8])$/.exec(e.code);
  if (f && !e.ctrlKey && !e.altKey) { e.preventDefault(); const c = SC[+f[1] - 1]; if (c && !e.repeat) openScene(c, e.shiftKey); return; }
  if (e.code === "F9" && !e.repeat) { e.preventDefault(); return $("m-rec").click(); }
  if (e.code === "F10" && !e.repeat) { e.preventDefault(); return $("m-bigpv").click(); }
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.type !== "range") return;
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") { e.preventDefault(); return e.shiftKey ? $("ds-redo").click() : $("ds-undo").click(); }
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyY") { e.preventDefault(); return $("ds-redo").click(); }
  if (!ED.sel || document.activeElement.type === "range") return;
  if (e.code === "Delete") { e.preventDefault(); return delSel(); }
  if (e.code === "Escape") return pick(null, true);
  const a = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.code];
  if (a) { e.preventDefault(); const k = e.shiftKey ? 2 : .25; nudge(a[0] * k, a[1] * k); }
});

/* ---------- تكبير اللايف على نفس الشاشة أو شاشة تانية (Extend) ---------- */
let screensInfo = null;
async function listScreens() {
  let list = [];
  if (STUDIO) list = await STUDIO.displays();
  else if (screensInfo) list = screensInfo.screens.map((x, i) => ({ id: String(i), w: x.width, h: x.height, here: x === screensInfo.currentScreen }));
  const sel = $("m-screen"), want = sel.value || store.get("screen", "");
  sel.replaceChildren(...list.map((x, i) => new Option(`شاشة ${i + 1}${x.here ? " (دي)" : ""}، ${x.w}×${x.h}`, x.id)));
  const other = list.find(x => !x.here); sel.value = list.some(x => x.id === want) ? want : other ? other.id : list[0] ? list[0].id : "";
  sel.hidden = list.length < 2;
  return list;
}
$("m-screen").onchange = e => store.set("screen", e.target.value);
let big = null;
$("m-full").onclick = async () => {
  if (STUDIO) { await listScreens(); const on = await STUDIO.project($("m-screen").value).catch(() => false); $("m-full").textContent = on ? "صغّر اللايف" : "كبّر اللايف"; return; }
  if (big && !big.closed) { big.close(); big = null; $("m-full").textContent = "كبّر اللايف"; return; }
  if (progUp()) return lastLine("شاشة اللايف مفتوحة خلاص في نافذة تانية", true);
  if (!screensInfo && window.getScreenDetails && screen.isExtended) { try { screensInfo = await window.getScreenDetails(); screensInfo.onscreenschange = listScreens; } catch { /* مارضيش */ } }
  await listScreens();
  const t = screensInfo && screensInfo.screens[+$("m-screen").value], pos = t ? `left=${t.availLeft},top=${t.availTop},width=${t.availWidth},height=${t.availHeight},fullscreen` : "width=1280,height=720";
  big = window.open(ROOT + "#obs=" + M.room + "&cam=main" + packRelay(), "avalive", "popup," + pos);
  if (!big) return lastLine("المتصفح منع النافذة. اسمح بالـ Pop-ups للصفحة دي ودوس تاني", true);
  $("m-full").textContent = "اقفل شاشة اللايف"; P.since = 0; lastLine("شاشة اللايف اتفتحت. دوس عليها مرة عشان تملى الشاشة والصوت يشتغل");
};
setInterval(() => { if (big && big.closed) { big = null; $("m-full").textContent = "كبّر اللايف"; } }, 1500);

/* ---------- التتر: بداية ونهاية، بأسامي الطاقم والموسيقى ---------- */
const T = { church: "", head: "", sub: "", len: 8, bg: "solid", inCrew: true, endPre: "كنتم مع", endWho: "", thanks: "اذكرونا في صلواتكم", autoIn: true, autoOut: true,
  crew: ["الإخراج", "التصوير", "الهندسة الإذاعية", "الصوت", "الجرافيك"].map(r => ({ r, n: "" })), ...store.get("titles", {}) };
const splitNames = s => String(s || "").split(/[،,\n]+/).map(x => x.trim()).filter(Boolean);
const saveT = () => { store.set("titles", T); paintTitles(); };
const churchName = () => T.church || (G.bar && G.bar.label) || "";
function titleData(k) {
  const crew = T.crew.map(c => ({ r: c.r.trim(), n: splitNames(c.n) })).filter(c => c.n.length), names = crew.reduce((a, c) => a + c.n.length, 0);
  const t = { id: Date.now(), k, church: churchName(), head: T.head, sub: T.sub, endPre: T.endPre, endWho: T.endWho || T.head || churchName(), thanks: T.thanks, bg: T.bg, crew, music: !!MUSIC.el };
  if (k === "in") { t.p1 = +T.len; if (!T.inCrew) t.crew = []; t.dur = t.p1 + (t.crew.length ? 3 + 1.1 * names : 0); }
  else { t.p1 = 5.5; t.roll = crew.length ? (100 + crew.length * 14 + names * 9) / 14 : 0; t.dur = t.p1 + t.roll + 5.5; }
  return t;
}
const hasTitle = k => !!(churchName() || T.head || (k === "out" && T.endWho) || (k === "out" && T.crew.some(c => c.n.trim())));
let titleT = null, titleEnd = null, closing = false;
function playTitle(k) {
  endTitle();
  G.title = titleData(k); sendGfx(); MUSIC.play(); paintTitles();
  return new Promise(ok => { titleEnd = ok; titleT = setTimeout(() => { if (closing) { titleEnd = null; ok(true); } else endTitle(true); }, G.title.dur * 1000); });
}
function endTitle(done = false) {
  clearTimeout(titleT); const f = titleEnd; titleEnd = null;
  if (G.title) { G.title = null; sendGfx(); MUSIC.stop(); }
  if (f) f(done);
  paintTitles();
}
/* الموسيقى بتتحفظ على الجهاز، وبتدخل على البث كمصدر صوت لوحدها */
const idb = fn => new Promise((ok, no) => { const q = indexedDB.open("ava-files", 1); q.onupgradeneeded = () => q.result.createObjectStore("files"); q.onerror = no; q.onsuccess = () => { const r = fn(q.result.transaction("files", "readwrite").objectStore("files")); r.onsuccess = () => { ok(r.result); q.result.close(); }; r.onerror = no; }; });
const MUSIC = {
  el: null, name: "", ctx: null, gain: null, t: null,
  async load(f) {
    this.clear(); const a = new Audio(URL.createObjectURL(f)); a.loop = true;
    await new Promise((ok, no) => { a.oncanplay = ok; a.onerror = no; a.load(); });
    this.ctx = new AudioContext(); this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
    const dest = this.ctx.createMediaStreamDestination(); this.ctx.createMediaElementSource(a).connect(this.gain).connect(dest);
    this.el = a; this.name = f.name || "موسيقى"; addSource("s-music", "موسيقى التتر", dest.stream, { audioOnly: true }); paintTitles();
  },
  play() { if (!this.el) return; clearTimeout(this.t); this.ctx.resume(); this.el.currentTime = 0; this.el.play().catch(() => {}); this.gain.gain.setTargetAtTime(1, this.ctx.currentTime, .4); },
  stop() { if (!this.el) return; this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, .6); clearTimeout(this.t); this.t = setTimeout(() => this.el && this.el.pause(), 3500); },
  clear() { if (!this.el) return; clearTimeout(this.t); this.el.pause(); URL.revokeObjectURL(this.el.src); this.el = null; this.ctx.close(); removeSource("s-music"); paintTitles(); }
};
$("t-music").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try { await MUSIC.load(f); $("t-msg").textContent = ""; await idb(s => s.put(f, "music:" + PROF.cur)).catch(() => {}); } catch { $("t-msg").textContent = "الملف ده مش شغال. جرّب MP3."; }
};
$("t-nomusic").onclick = () => { MUSIC.clear(); idb(s => s.delete("music:" + PROF.cur)).catch(() => {}); };
const loadMusic = () => idb(s => s.get("music:" + PROF.cur)).then(f => f && MUSIC.load(f)).catch(() => {});

for (const [id, key] of [["t-church", "church"], ["t-head", "head"], ["t-sub", "sub"], ["t-thanks", "thanks"], ["t-endpre", "endPre"], ["t-endwho", "endWho"]]) $(id).oninput = e => { T[key] = e.target.value; store.set("titles", T); };
for (const [id, key] of [["t-len", "len"], ["t-bg", "bg"]]) $(id).onchange = e => { T[key] = e.target.value; saveT(); };
for (const [id, key] of [["t-increw", "inCrew"], ["t-autoin", "autoIn"], ["t-autoout", "autoOut"]]) $(id).onchange = e => { T[key] = e.target.checked; saveT(); };
let crewSig = "";
function paintTitles() {
  const act = document.activeElement;
  for (const [id, v] of [["t-church", T.church], ["t-head", T.head], ["t-sub", T.sub], ["t-thanks", T.thanks], ["t-endpre", T.endPre], ["t-endwho", T.endWho]]) if (act !== $(id)) $(id).value = v;
  $("t-endwho").placeholder = T.head || churchName() || "اسم الكنيسة أو المناسبة";
  $("t-church").placeholder = (G.bar && G.bar.label) || "اسم الكنيسة";
  $("t-len").value = T.len; $("t-bg").value = T.bg; $("t-increw").checked = T.inCrew; $("t-autoin").checked = T.autoIn; $("t-autoout").checked = T.autoOut;
  for (const k of ["in", "out"]) { const on = !!G.title && G.title.k === k; $("t-" + k).setAttribute("aria-pressed", String(on)); $("t-" + k).textContent = on ? "وقّف التتر" : k === "in" ? "شغّل تتر البداية" : "شغّل تتر النهاية"; }
  $("t-mname").textContent = MUSIC.el ? MUSIC.name : "من غير موسيقى. صوت الكنيسة يفضل طالع"; $("t-nomusic").hidden = !MUSIC.el;
  if (crewSig === String(T.crew.length) && $("t-crew").children.length) return;
  crewSig = String(T.crew.length);
  $("t-crew").replaceChildren(...T.crew.map((c, i) => {
    const li = el("li"), r = el("input"), n = el("input");
    r.value = c.r; n.value = c.n; r.maxLength = 40; n.maxLength = 300; r.setAttribute("aria-label", "الدور"); n.setAttribute("aria-label", "الأسامي"); r.placeholder = "الدور"; n.placeholder = "الأسامي، وبينهم فاصلة";
    r.oninput = () => { c.r = r.value; store.set("titles", T); }; n.oninput = () => { c.n = n.value; store.set("titles", T); };
    li.append(r, n, gDel("امسح السطر", () => { T.crew.splice(i, 1); crewSig = ""; saveT(); })); return li;
  }));
}
$("t-add").onclick = () => { T.crew.push({ r: "", n: "" }); saveT(); $("t-crew").lastElementChild.firstElementChild.focus(); };
$("t-cams").onclick = () => {
  const names = Object.values(members).sort((a, b) => a.num - b.num).map(m => m.name).filter(Boolean);
  if (!names.length) { $("t-msg").textContent = "مفيش مصورين متسجلين لسه."; return; }
  let c = T.crew.find(x => /تصوير|مصور/.test(x.r)); if (!c) T.crew.push(c = { r: "التصوير", n: "" });
  c.n = [...new Set([...splitNames(c.n), ...names])].join("، "); crewSig = ""; $("t-msg").textContent = ""; saveT();
};
for (const k of ["in", "out"]) {
  $("t-" + k).onclick = () => { if (G.title && G.title.k === k) return endTitle(); if (!hasTitle(k)) { $("t-msg").textContent = "اكتب اسم الكنيسة أو المناسبة الأول."; return $("t-church").focus(); } $("t-msg").textContent = ""; playTitle(k); };
  $("t-try-" + k).onclick = () => { // معاينة عند المخرج بس، مابتطلعش على الهوا
    const t = titleData(k); drawGfx($("pvw-gfx"), { ...GFX0, color: G.color, logo: G.logo, logo2: G.logo2, logo3: G.logo3, title: t });
    clearTimeout(MUSIC.tryT); MUSIC.tryT = setTimeout(() => { MUSIC.tryT = null; paintPvw(); }, t.dur * 1000); $("pvw-note").hidden = true;
  };
}

/* ---------- البنود: القداس بإعداداته، والعشية بإعداداتها. كل تعديل بيتحفظ لوحده على البند المفتوح ---------- */
const PROF = { cur: "القداس", names: ["القداس", "العشية"], ...store.get("profiles", {}) };
const saveProf = () => { store.set("profiles", PROF); paintProf(); };
const snapshot = () => JSON.parse(JSON.stringify({ v: 1, G: { ...G, title: null, black: false, card: null, lt: null }, people, slates, T, X, KEY: { ...KEY, on: false }, DUO, out: outOpt, inputs, mix: store.get("mix", "300"), kind: store.get("mixkind", "fade") }));
async function applySnap(d) {
  G = { ...GFX0, ...d.G, title: null, black: false }; people = d.people || []; slates = d.slates || slates; X = { v: 100, mute: false, ch: {}, ...d.X };
  Object.assign(T, d.T); KEY = { ...KEY, ...d.KEY, on: false }; Object.assign(DUO, { box: null }, d.DUO, { on: false }); ED.undo = []; ED.redo = []; ED.sel = null;
  if (!outOn) Object.assign(outOpt, d.out); store.set("out", outOpt); store.set("people", people); store.set("slates", slates); store.set("titles", T);
  store.set("mix", d.mix); store.set("mixkind", d.kind); $("mix-ms").value = d.mix; $("mix-kind").value = d.kind;
  for (const u in INPUTS) { // المداخل: نفس الجهاز يفضل شغال من غير ما يقطع
    const w = (d.inputs || {})[u] || {}, was = inputs[u] || {}; inputs[u] = { ...w }; store.set("inputs", inputs); $(INPUTS[u].dev).value = w.id || $(INPUTS[u].dev).value;
    if (S.items.has(u) && !w.on) removeSource(u); else if (w.on && (!S.items.has(u) || was.id !== w.id)) await startInput(u);
  }
  crewSig = ""; sendGfx(); autoTag(); sendMix(); sendKey(); sendPip(); if (!outOn) pushAll(); renderMixer(true); paintInputs(); paintTitles(); paintOut();
}
async function useProfile(name) {
  if (name === PROF.cur) return;
  const prev = PROF.cur; endTitle();
  await putProf(PROF.cur);
  const d = await idb(s => s.get("prof:" + name)).catch(() => null);
  PROF.cur = name; if (!PROF.names.includes(name)) PROF.names.push(name); saveProf();
  if (!d) await idb(s => s.put(SC, scKey())).catch(() => {}); await loadSc();
  if (d) { await applySnap(d); MUSIC.clear(); await loadMusic(); if (M.air !== "s-doc" && !pipOn("s-doc")) { $("d-close").onclick(true); loadDoc(); } }
  else { for (const k of ["music", "doc"]) { const f = await idb(s => s.get(k + ":" + prev)).catch(() => null); if (f) await idb(s => s.put(f, k + ":" + name)); } }
  lastLine(d ? `فتحت إعدادات ${name}` : `${name}: بدأنا بنسخة من الإعدادات اللي فاتت. عدّل فيها براحتك وهتتحفظ لوحدها`);
}
function paintProf() {
  $("m-prof").replaceChildren(...PROF.names.map(n => new Option(n, n)), new Option("بند جديد أو تعديل…", "*")); $("m-prof").value = PROF.cur;
  $("pr-list").replaceChildren(...PROF.names.map(n => {
    const li = el("li", "row"), i = el("input", "grow"), x = gDel("امسح " + n, async () => {
      if (x.dataset.sure !== "1") { x.dataset.sure = "1"; x.textContent = "متأكد؟"; return; }
      for (const k of PKIND) await idb(s => s.delete(k + n)).catch(() => {});
      PROF.names = PROF.names.filter(y => y !== n); saveProf();
    });
    i.value = n; i.maxLength = 30; i.setAttribute("aria-label", "اسم البند"); x.disabled = n === PROF.cur;
    i.onchange = async () => {
      const w = i.value.trim(); if (!w || PROF.names.includes(w)) { i.value = n; return; }
      for (const k of ["prof:", "music:", "doc:", "scenes:"]) { const v = await idb(s => s.get(k + n)); if (v) { await idb(s => s.put(v, k + w)); await idb(s => s.delete(k + n)); } }
      PROF.names = PROF.names.map(y => (y === n ? w : y)); if (PROF.cur === n) PROF.cur = w; saveProf();
    };
    li.append(i, x); return li;
  }));
}
$("m-prof").onchange = async e => { const v = e.target.value; e.target.disabled = true; try { if (v === "*") { paintProf(); $("d-prof").showModal(); } else await useProfile(v); } catch { lastLine("البند مافتحش. جرّب تاني", true); } e.target.disabled = false; $("m-prof").value = PROF.cur; };
$("pr-form").onsubmit = async e => { e.preventDefault(); const n = $("pr-name").value.trim(); if (!n) return; $("pr-name").value = ""; $("d-prof").close(); await useProfile(n); };
/* حفظ باسم: اللي على الشاشة يتحفظ على القداس أو العشية أو أي مناسبة، ويفضل مفتوح عليها */
const PKIND = ["prof:", "scenes:", "music:", "doc:"];
const whenSaved = t => (t ? "اتحفظت " + new Date(t).toLocaleString("ar-EG-u-nu-latn", { weekday: "long", hour: "numeric", minute: "2-digit" }) : "لسه ماتحفظتش");
const tidy = v => { if (Array.isArray(v)) return v.map(tidy); if (!v || typeof v !== "object") return v; const o = {}; for (const k of Object.keys(v).sort()) { const x = tidy(v[k]); if (x !== undefined && x !== null && !(typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length)) o[k] = x; } return o; };
const bare = d => { if (!d) return ""; const { at, ...o } = d; return JSON.stringify(tidy(o)); };
async function putProf(n) { await idb(s => s.put({ ...snapshot(), at: Date.now() }, "prof:" + n)); await idb(s => s.put(SC, "scenes:" + n)); }
async function saveAs(name, both) {
  const from = PROF.cur;
  if (name !== from) {
    if (both || !(await idb(s => s.get("prof:" + from)))) await putProf(from);
    for (const k of ["music:", "doc:"]) { const f = await idb(s => s.get(k + from)); await idb(s => (f ? s.put(f, k + name) : s.delete(k + name))); }
  }
  await putProf(name); PROF.cur = name; if (!PROF.names.includes(name)) PROF.names.push(name); saveProf(); await loadSc();
  $("d-save").close(); lastLine(`إعدادات «${name}» اتحفظت`); $("m-save").textContent = "اتحفظت"; setTimeout(() => { $("m-save").textContent = "احفظ الإعدادات"; }, 2000);
}
const svTry = fn => fn().catch(() => { $("sv-msg").textContent = "الحفظ مانفعش. ممكن مساحة الجهاز تكون مليانة."; });
const svPick = name => svTry(async () => {
  const cur = PROF.cur; if (name === cur) return saveAs(name);
  const old = await idb(s => s.get("prof:" + name)), mine = await idb(s => s.get("prof:" + cur)), changed = !!mine && bare(mine) !== bare(snapshot());
  if (!old && !changed) return saveAs(name);
  $("sv-pick").hidden = true; $("sv-ask").hidden = false;
  $("sv-q").textContent = (old ? `إعدادات «${name}» القديمة هتتبدل باللي قدامك. ` : "") + (changed ? `وإنت غيّرت حاجات و«${cur}» مفتوح. التغييرات دي لإيه؟` : "");
  $("sv-only").textContent = changed ? `لـ «${name}» بس، و«${cur}» يرجع لآخر حفظ` : `بدّل إعدادات «${name}»`; $("sv-only").onclick = () => svTry(() => saveAs(name));
  $("sv-both").hidden = !changed; $("sv-both").textContent = "للاتنين"; $("sv-both").onclick = () => svTry(() => saveAs(name, true)); $("sv-only").focus();
});
$("m-save").onclick = async () => {
  $("sv-pick").hidden = false; $("sv-ask").hidden = true; $("sv-msg").textContent = ""; $("sv-name").value = "";
  const at = {}; for (const n of PROF.names) { const d = await idb(s => s.get("prof:" + n)).catch(() => null); at[n] = d ? d.at || 0 : null; }
  $("sv-list").replaceChildren(...PROF.names.map(n => { const li = el("li"), b = el("button", "key" + (n === PROF.cur ? " cur" : "")); b.append(el("b", "", n), el("small", "", (n === PROF.cur ? "المفتوحة دلوقتي، " : "") + (at[n] === 0 ? "محفوظة" : whenSaved(at[n])))); b.onclick = () => svPick(n); li.append(b); return li; }));
  $("d-save").showModal();
};
$("sv-form").onsubmit = e => { e.preventDefault(); const n = $("sv-name").value.trim(); if (n) svPick(n); };
/* قبل ما تفتح: قداس ولا عشية؟ */
let svc = PROF.cur;
const paintSvc = () => $("m-svc").replaceChildren(...PROF.names.map(n => { const b = el("button", "", n); b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(n === svc)); b.onclick = () => { svc = n; paintSvc(); }; return b; }));
paintSvc();
/* نقل الإعدادات لجهاز تاني، أو من الموقع للبرنامج. مفاتيح البث مابتتنقلش */
$("pr-out").onclick = async () => {
  await putProf(PROF.cur); const all = {};
  for (const n of PROF.names) { const d = await idb(s => s.get("prof:" + n)); if (d) all[n] = { ...d, scenes: await idb(s => s.get("scenes:" + n)) || [] }; }
  const a = el("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: "ava-bigol", all })], { type: "application/json" })); a.download = "AVA-Bigol-settings.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$("pr-in").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (d.app !== "ava-bigol" || !d.all) throw 0;
    for (const n in d.all) { const { scenes, ...o } = d.all[n]; await idb(s => s.put(o, "prof:" + n)); if (Array.isArray(scenes)) await idb(s => s.put(scenes, "scenes:" + n)); if (!PROF.names.includes(n)) PROF.names.push(n); }
    if (d.all[PROF.cur]) { await applySnap(d.all[PROF.cur]); await loadSc(); }
    saveProf(); $("pr-msg").textContent = "الإعدادات اتنقلت.";
  } catch { $("pr-msg").textContent = "الملف ده مش ملف إعدادات البرنامج."; }
};
const loadDoc = () => idb(s => s.get("doc:" + PROF.cur)).then(f => f && f.length && openDoc(f, true)).catch(() => {});

/* ---------- برنامج الويندوز: البث والتسجيل ---------- */
const DN = { yt: "يوتيوب", fb: "فيسبوك", x: "سيرفر تاني" };
let outUp = false, outOn = false, outBusy = false, sure = 0, outOpt = { yt: true, fb: false, x: false, mode: "both", quality: "1080", ...store.get("out", {}) };
function studioProgram() { if (STUDIO && P.conn) { P.conn.close(); P.conn = null; P.live = null; P.since = 0; MON.mv = null; } if (STUDIO) STUDIO.openProgram("#obs=" + M.room + "&cam=main" + packRelay(), outOpt.quality).catch(() => lastLine("شاشة البث مافتحتش. اقفل البرنامج وافتحه تاني", true)); }
window.studioMonitor = async () => { // صورة البث النهائية نفسها، بالجرافيك والكروما
  try {
    await STUDIO.pick("pgm");
    const st = await navigator.mediaDevices.getDisplayMedia({ video: { width: outOpt.quality === "720" ? 1280 : 1920, height: outOpt.quality === "720" ? 720 : 1080, frameRate: 30 } }), v = $("pgm-live"); // نفس مقاس البث: أول واحد يطلب الصورة بيحدد مقاسها للكل
    v.srcObject = st; await v.play(); v.hidden = false; $("m-mon").classList.add("real");
    st.getVideoTracks()[0].onended = () => { v.hidden = true; $("m-mon").classList.remove("real"); };
  } catch { $("m-mon").classList.remove("real"); }
};
if (outOpt.mode === "rec") outOpt.mode = "both";
let K = { yt: false, fb: false, x: false, acc: {} };
async function paintOut() {
  if (!STUDIO) return;
  K = await STUDIO.keys(); const a = K.acc || {};
  $("yt-st").textContent = a.linked ? a.name + "، مربوطة" : a.expired ? "الربط انتهى. اربطها تاني" : K.key ? "بالـ Stream key" : "مش مربوطة";
  $("yt-open").textContent = a.linked || K.key ? "تعديل" : "اربط القناة"; $("c-yt").classList.toggle("ok", K.yt);
  $("fb-st").textContent = K.fb ? "المفتاح محفوظ" : "مش مربوطة"; $("fb-open").textContent = K.fb ? "تعديل" : "اربط الصفحة"; $("c-fb").classList.toggle("ok", K.fb);
  $("yt-on").hidden = !a.linked; $("yt-setup").hidden = !!a.linked; $("yt-manual").hidden = !!a.linked; $("yt-name").textContent = a.name || ""; $("yt-exp").textContent = a.expired ? "الربط القديم انتهى. سجّل دخول تاني." : "";
  $("yt-go").disabled = !a.ready; $("yt-fname").textContent = a.ready ? "الملف جاهز، غيّره" : "اختار ملف الـ JSON";
  for (const n in DN) $("key-" + n).placeholder = (n === "yt" ? K.key : K[n]) ? "محفوظ ومتشفر على الجهاز" : n === "x" ? "rtmp://server/app/key" : "الصق الـ Stream key";
  $("o-quality").value = outOpt.quality; $("o-quality").disabled = outOn || recOn;
  const b = $("m-golive"); b.textContent = outBusy ? "لحظة…" : closing ? "وقّف فوراً من غير تتر" : outOn ? ("وقّف البث") : "ابدأ اللايف"; b.classList.toggle("on", outOn); b.disabled = outBusy;
  if ($("d-live").open) paintReady();
}
const willGo = () => Object.keys(DN).filter(n => outOpt.mode !== "rec" && outOpt[n] && K[n]);
function paintReady() {
  for (const e of document.getElementsByName("gl-mode")) e.checked = e.value === outOpt.mode;
  $("gl-dests").hidden = outOpt.mode === "rec";
  $("gl-dests").replaceChildren(...["yt", "fb", ...(K.x ? ["x"] : [])].map(n => {
    const row = el("div", "gd"), l = el("label", "check"), c = el("input");
    c.type = "checkbox"; c.checked = !!outOpt[n] && K[n]; c.disabled = !K[n]; c.onchange = () => { outOpt[n] = c.checked; store.set("out", outOpt); paintReady(); };
    l.append(c, el("span", "", DN[n] + (n === "yt" && K.acc.linked ? ": " + K.acc.name : ""))); row.append(l);
    if (!K[n]) { const b = el("button", "key", "اربطه الأول"); b.type = "button"; b.onclick = () => $(n === "yt" ? "d-yt" : "d-fb").showModal(); row.append(b); }
    return row;
  }));
  $("gl-yt").hidden = !(willGo().includes("yt") && K.acc.linked);
  $("gl-go").textContent = outOpt.mode === "rec" ? "ابدأ التسجيل" : "ابدأ البث"; $("gl-go").disabled = !progUp() || (outOpt.mode !== "rec" && !willGo().length);
  const picture = !!M.air && avail(M.air), sound = Date.now() - peakAt < 5000, intro = T.autoIn && hasTitle("in"), row = (ok, y, n) => { const li = el("li", ok ? "ok" : "no"); li.innerHTML = icon(ok ? "check" : "triangle-alert"); li.append(el("span", "", ok ? y : n)); return li; };
  $("gl-checks").replaceChildren(row(picture, "الصورة: " + label(M.air), "مفيش صورة على الهوا. اختار كاميرا ودوس «حوّلها لايف»"), row(sound, "الصوت واصل", "مفيش صوت طالع. راجع الميكسر"),
    ...(outOpt.mode === "rec" ? [] : [row(willGo().length > 0, "هيطلع على " + willGo().map(n => DN[n]).join(" و"), "مفيش قناة مختارة")]), ...(intro ? [row(true, "هيبدأ بتتر البداية", "")] : []));
}
function openReady() {
  $("gl-msg").textContent = ""; $("gl-vid").srcObject = $("pgm-live").srcObject; $("gl-vid").play().catch(() => {});
  if (!$("gl-title").value.trim() || $("gl-title").dataset.auto) { $("gl-title").value = [T.head, churchName()].filter(Boolean).join(" | ").slice(0, 100); $("gl-title").dataset.auto = "1"; }
  $("gl-priv").value = store.get("ytpriv", "public"); $("d-live").showModal(); paintOut();
}
every(700, () => { if ($("d-live").open) paintReady(); if (M.on && !MON.mv) paintLive(); });
function outStatus(s) {
  if (s.error) lastLine(s.error, true);
  if (s.on === undefined && !s.saved) return;
  if (s.on !== undefined && s.on !== outOn) { outOn = s.on; paintOut(); }
  if (s.saved) lastLine("التسجيل اتحفظ في فولدر Videos ← AVA Bigol FOR Live");
  if (s.on === undefined) return;
  recOn = s.rec === "on"; recSince = s.recSince || 0; paintRec(s.rec === "error"); outUp = Object.values(s.dests || {}).some(d => d.state === "live") || (!Object.keys(s.dests || {}).length && recOn);
  $("o-stats").replaceChildren(...Object.entries(s.dests || {}).map(([n, d]) => {
    const li = el("li"), t = { connecting: "بيتصل…", live: "شغال", retry: "قطع، بيرجع لوحده…", error: "مش قادر يتصل" }[d.state];
    li.dataset.s = d.state; li.append(el("b", "", DN[n]), el("span", "", t + (d.kbps ? "، " + (d.kbps / 1000).toFixed(1) + " ميجا" : "")), el("small", "", d.note || "")); return li;
  }), ...(s.rec === "on" ? [(() => { const li = el("li"); li.dataset.s = "live"; li.append(el("b", "", "التسجيل"), el("span", "", "شغال")); return li; })()] : s.rec === "error" ? [el("li", "", "التسجيل وقف. راجع مساحة الهارد.")] : []));
  const y = s.youtube; ytLink = y ? y.link : "";
  $("yt-now").hidden = !y; if (y) $("yt-now-t").textContent = (y.life === "live" ? "على الهوا" : "يوتيوب بيستقبل الصورة…") + (y.viewers === null || y.viewers === undefined ? "" : "، " + y.viewers + " مشاهد");
  $("m-dests").replaceChildren(...Object.entries(s.dests || {}).map(([n, d]) => { const li = el("li", "", DN[n] + (n === "yt" && y && y.viewers !== null && y.viewers !== undefined ? " " + y.viewers + " مشاهد" : d.kbps ? " " + (d.kbps / 1000).toFixed(1) + " ميجا" : "")); li.dataset.s = d.state; return li; }));
  paintClock();
}
let ytLink = "", recSince = 0, recBusy = false;
function paintRec(bad) { const b = $("m-rec"); b.classList.toggle("on", recOn); b.setAttribute("aria-pressed", String(recOn)); $("m-rect").textContent = bad ? "التسجيل وقف، راجع الهارد" : recOn ? mmss(Date.now() - recSince) : "سجّل"; b.disabled = recBusy; $("o-quality").disabled = recOn || outOn; $("y-replay").disabled = !(recOn || outOn); }
if (STUDIO) {
  setInterval(() => { if (recOn) paintRec(); }, 1000);
  $("m-rec").onclick = async () => { if (recBusy) return; recBusy = true; const on = !recOn; paintRec(); try { await STUDIO.record(on, outOpt.quality); if (on) lastLine("التسجيل بدأ. بيتحفظ على الجهاز بس"); } catch (e) { lastLine(e.message, true); } recBusy = false; paintRec(); };
  $("y-replay").onclick = async () => {
    const b = $("y-replay"); b.disabled = true; $("y-msg").textContent = "";
    try { const r = await STUDIO.replay(+$("y-rsec").value); await openVideo(new File([r.data], r.name, { type: "video/mp4" }), "إعادة اللقطة"); VID.playbackRate = +$("y-rate").value; if (M.air !== "s-video") { M.pvw = "s-video"; targetChanged(); } lastLine("اللقطة في المعاينة. دوس «شغّل» وحوّلها"); } catch (e) { $("y-msg").textContent = e.message; }
    paintRec();
  };
  STUDIO.onStats(v => { ST.cpu = v.cpu; ST.free = v.free; paintStats(); });
  document.body.classList.add("studio");
  document.querySelectorAll("[data-studio]").forEach(e => { e.hidden = false; });
  document.querySelectorAll("[data-web]").forEach(e => { e.hidden = true; });
  STUDIO.onStatus(outStatus);
  STUDIO.onProjector(on => { $("m-full").textContent = on ? "صغّر اللايف" : "كبّر اللايف"; });
  STUDIO.onDisplays(() => listScreens()); listScreens();
  STUDIO.onWebClosed(() => { removeSource("s-web"); paintSrcTab(); });
  const MSG = { yt: "yt-msg", fb: "fb-msg", x: "o-msg" };
  for (const n in DN) {
    $("save-" + n).onclick = async () => { try { await STUDIO.setKey(n, $("key-" + n).value); outOpt[n] = !!$("key-" + n).value.trim(); $("key-" + n).value = ""; $(MSG[n]).textContent = n === "fb" && outOpt.fb ? "اتحفظ. الصفحة جاهزة للبث." : ""; store.set("out", outOpt); } catch (e) { $(MSG[n]).textContent = e.message; } paintOut(); };
  }
  for (const e of document.getElementsByName("gl-mode")) e.onchange = () => { outOpt.mode = e.value; store.set("out", outOpt); paintReady(); };
  $("gl-title").oninput = () => { delete $("gl-title").dataset.auto; };
  $("gl-priv").onchange = e => store.set("ytpriv", e.target.value);
  $("yt-open").onclick = () => { $("yt-msg").textContent = ""; $("d-yt").showModal(); }; $("fb-open").onclick = () => { $("fb-msg").textContent = ""; $("d-fb").showModal(); };
  $("yt-file").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; try { await STUDIO.ytFile(await f.text()); $("yt-msg").textContent = ""; } catch (x) { $("yt-msg").textContent = x.message; } paintOut(); };
  $("yt-go").onclick = async () => {
    $("yt-msg").textContent = ""; $("yt-go").textContent = "كمّل في المتصفح…";
    try { await STUDIO.ytLink(); outOpt.yt = true; store.set("out", outOpt); lastLine("قناة يوتيوب اتربطت"); } catch (x) { if (x.message !== "الربط اتلغى.") $("yt-msg").textContent = x.message; }
    $("yt-go").textContent = "سجّل دخول بجوجل"; paintOut();
  };
  $("d-yt").onclose = () => STUDIO.ytCancel();
  $("yt-off").onclick = async () => { try { await STUDIO.ytUnlink(); } catch (x) { $("yt-msg").textContent = x.message; } paintOut(); };
  $("yt-copy").onclick = () => copy(ytLink, $("yt-copy"));
  $("o-quality").onchange = e => { const was = outOpt.quality === "720"; outOpt.quality = e.target.value; store.set("out", outOpt); if (was !== (outOpt.quality === "720")) { studioProgram(); lastLine("بيغيّر المقاس. الكاميرات هترجع خلال ثواني"); } };
  $("o-folder").onclick = () => STUDIO.folder();
  $("o-listen").onchange = e => STUDIO.listen(e.target.checked);
  $("m-golive").onclick = async () => {
    if (outBusy) return;
    if (!outOn) return openReady();
    if (outOn && !closing && Date.now() - sure > 3000) { sure = Date.now(); $("m-golive").textContent = "متأكد؟ دوس تاني"; setTimeout(paintOut, 3000); return; }
    if (closing) return endTitle();                       // دوسة وسط تتر النهاية = وقّف فوراً
    if (outOn && T.autoOut && hasTitle("out") && progUp()) { closing = true; sure = 0; const p = playTitle("out"); paintOut(); await p; }
    await runLive(false);
  };
  $("gl-form").onsubmit = async e => { e.preventDefault(); if (outBusy || outOn) return; $("gl-msg").textContent = ""; $("gl-go").disabled = true; $("gl-go").textContent = "بيجهّز القناة…"; if (await runLive(true)) $("d-live").close(); };
  RC.start = async () => { await openReady(); if (!progUp()) return lastLine("شاشة البث لسه بتفتح", true); if ($("gl-go").disabled) return lastLine("اربط القناة من الكمبيوتر الأول: تبويب البث", true); $("gl-form").requestSubmit(); };
  RC.stop = () => { sure = Date.now(); $("m-golive").click(); };
  async function runLive(start) {
    outBusy = true; paintOut();
    let intro = false, good = true;
    try {
      if (!start) await STUDIO.stop();
      else {
        const go = willGo(), o = { ...outOpt, title: $("gl-title").value, privacy: $("gl-priv").value, record: outOpt.mode !== "live" }; for (const n in DN) o[n] = go.includes(n);
        intro = T.autoIn && hasTitle("in") && progUp();
        if (intro) { G.black = true; sendGfx(); }        // أول حاجة الناس تشوفها التتر، مش نص صورة
        outUp = false; await STUDIO.start(o); $("o-msg").textContent = ""; lastLine(outOpt.mode === "rec" ? "التسجيل بدأ" : "البث بدأ على " + go.map(n => DN[n]).join(" و"));
        if (intro) { $("d-live").close(); for (let i = 0; i < 40 && !outUp; i++) await new Promise(ok => setTimeout(ok, 200)); }
      }
    } catch (e) { good = false; $("gl-msg").textContent = $("o-msg").textContent = e.message; lastLine(e.message, true); }
    if (intro) { if (good) playTitle("in"); G.black = false; sendGfx(); }
    if (closing) { closing = false; endTitle(); }
    outBusy = false; sure = 0; paintOut();
    return good;
  }
  $("w-open").onclick = async () => {
    const u = $("w-url").value.trim(); if (!u) return $("w-url").focus();
    $("w-msg").textContent = "بيفتح…";
    try {
      removeSource("s-web"); await STUDIO.openWeb(u); await STUDIO.pick("web");
      const st = await navigator.mediaDevices.getDisplayMedia({ video: { width: 1920, height: 1080, frameRate: 30 }, audio: true });
      addSource("s-web", "الويب", st); S.items.get("s-web").title = "يوتيوب أو صفحة"; if (M.air !== "s-web") choose("s-web");
      $("w-msg").textContent = "شغّل ووقّف الفيديو من نافذته. ماتصغّرهاش.";
    } catch (e) { $("w-msg").textContent = /[\u0600-\u06ff]/.test(e.message) ? e.message : "الصفحة مافتحتش. جرّب لينك تاني."; }
    paintSrcTab();
  };
  $("w-close").onclick = () => { STUDIO.closeWeb(); removeSource("s-web"); $("w-msg").textContent = ""; };
  paintOut();
}
// اختيار الشاشة أو النافذة جوه برنامج الويندوز
async function pickScreen() {
  const list = await STUDIO.screens(), d = $("d-pick");
  return new Promise(ok => {
    $("pick-list").replaceChildren(...list.map(s => { const b = el("button", "pickone"), im = el("img"); im.src = s.img; im.alt = ""; b.append(im, el("span", "", s.name)); b.onclick = async () => { await STUDIO.pick("screen", s.id); d.returnValue = "1"; ok(true); d.close(); }; return b; }));
    d.onclose = () => ok(false); d.showModal();
  });
}

/* ---------- ميكسر الصوت اللي طالع على البث ---------- */
let X = { v: 100, mute: false, ch: {}, ...store.get("mixer", {}) };
const isInput = uid => uid === "s-pc" || uid === "s-mic";
const chan = (x, uid) => ({ mode: isInput(uid) || uid === "s-music" ? "on" : isSrc(uid) ? "follow" : x.def || "follow", v: 100, d: 0, mono: uid === "s-pc", even: false, ...(x.ch[uid] || {}) });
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
  meters.clear(); buildMx(rows);
  // اختيار سريع: مين اللي صوته طالع على اللايف
  const opts = [["s-pc", "ميكسر الكنيسة"], ["s-mic", "المايك"], ["follow", "صوت الكاميرا اللي على الهوا"], ...cams.map(u => [u, "صوت " + label(u) + " بس"])];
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
      const fl = el("div", "row wrapy");
      for (const [key, text] of [["mono", "وزّعه على الناحيتين"], ["even", "وحّد العالي والواطي"]]) { const l = el("label", "check"), c = el("input"); c.type = "checkbox"; c.checked = !!chan(X, w.u)[key]; c.onchange = () => { set({ [key]: c.checked }); sendMix(); }; l.append(c, el("span", "", text)); fl.append(l); }
      lb.append(t, d); li.querySelector("input[type=range]").max = 300; li.querySelector("input[type=range]").value = chan(X, w.u).v; li.append(fl, lb, el("small", "warn"));
    }
    return li;
  }));
}
/* الميكسر السريع تحت الكاميرات: دايماً قدام المخرج */
const mx = new Map(); let peakAt = 0, lastPeak = 0;
function buildMx(rows) {
  mx.clear();
  const one = (name, uid, get, set, max, btn) => {
    const li = el("li"), sl = el("input"), mt = el("div", "meter"), bar = el("i"), db = el("small"), say = () => { db.textContent = sl.value + "%"; };
    sl.type = "range"; sl.min = 0; sl.max = max; sl.value = get(); sl.setAttribute("aria-label", "مستوى " + name); say();
    sl.oninput = () => { say(); set(+sl.value); sendMix(); }; sl.onchange = () => renderMixer(true);
    mt.append(bar); mx.set(uid, bar); li.append(el("b", "", name), btn, mt, sl, db); return li;
  };
  const tog = (on, yes, no, fn) => { const b = el("button", "onoff", on ? yes : no); b.setAttribute("aria-pressed", String(on)); b.onclick = fn; return b; };
  const list = rows.filter(w => w.mic).map(w => {
    const h = chan(X, w.u), base = isInput(w.u) || w.u === "s-music" ? "on" : "follow", set = o => { X.ch[w.u] = { ...chan(X, w.u), ...o }; };
    return one(w.name, w.u, () => chan(X, w.u).v, v => set({ v }), isInput(w.u) ? 300 : 150, tog(h.mode !== "off", h.mode === "follow" ? "مع الصورة" : "طالع", "مقفول", () => { set({ mode: h.mode === "off" ? base : "off" }); X.out = ""; sendMix(); renderMixer(true); }));
  });
  const main = one("الصوت الرئيسي", "*", () => X.v, v => { X.v = v; }, 150, tog(!X.mute, "طالع", "مكتوم", () => { X.mute = !X.mute; sendMix(); renderMixer(true); })); main.className = "master";
  if (!S.items.has("s-pc")) { const li = el("li", "add"), b = el("button", "key", "وصّل ميكسر الكنيسة"); b.onclick = () => document.querySelector("[data-tab=p-aud]").click(); li.append(b); list.push(li); }
  $("mx").replaceChildren(main, ...list);
}
function askMic(u) {
  if (isAir(u)) return lastLine("انقل الكاميرا من الهوا الأول، عشان الصورة هتقطع لحظة", true);
  if (M.live.has(u)) send(M.live.get(u), { t: "mic", on: true });
  lastLine("المصور لازم يوافق على المايك من موبايله");
}
async function pickOut(v) {
  if (isInput(v) && !S.items.has(v) && !(await startInput(v))) return;
  const keep = u => { const { mode, ...o } = chan(X, u); return o; };
  for (const u of ["s-pc", "s-mic"]) X.ch[u] = { ...keep(u), mode: u === v ? "on" : "off" };
  X.def = v === "follow" ? "follow" : "off";
  for (const u in X.ch) if (!isSrc(u)) X.ch[u] = { v: X.ch[u].v, d: 0 };
  if (members[v]) { X.ch[v] = { ...keep(v), mode: "on" }; if (M.live.has(v) && !M.live.get(v).mic) askMic(v); }
  X.out = v; sendMix(); renderMixer(true);
}
/* مدخلين من الكمبيوتر: ساوند الكنيسة (الميكسر) زي ما هو، والمايك بتنضيف الدوشة */
const INPUTS = { "s-pc": { name: "ميكسر الكنيسة", dev: "a-dev", btn: "a-pc" }, "s-mic": { name: "المايك", dev: "a-dev2", btn: "a-mic" } };
const inputs = store.get("inputs", {});
async function startInput(uid) {
  const k = INPUTS[uid], id = $(k.dev).value, voice = uid === "s-mic";
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: voice, autoGainControl: voice, channelCount: { ideal: voice ? 1 : 2 }, sampleRate: { ideal: 48000 }, ...(id ? { deviceId: { exact: id } } : {}) } });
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
const quietAt = {};
function onLevels(l) {
  if ((l["*"] || 0) > .004) peakAt = Date.now(); lastPeak = Math.min(1, l["*"] || 0);
  const clip = v => `inset(0 0 0 ${(100 - Math.sqrt(Math.min(1, v)) * 100).toFixed(0)}%)`;
  for (const [u, bar] of mx) bar.style.clipPath = clip(l[u] || 0); $("gl-meter").style.clipPath = clip(lastPeak);
  for (const [u, bar] of meters) { const v = Math.min(1, l[u] || 0);
    if (isInput(u)) { // تنبيه لو الميكسر ساكت أو عالي زيادة
      if (v > .004 || !audible(u) || G.title) quietAt[u] = 0; else quietAt[u] = quietAt[u] || Date.now();
      const w = bar.closest("li").querySelector(".warn"), t = quietAt[u] && Date.now() - quietAt[u] > 8000 ? "مفيش صوت داخل. راجع السلك والمدخل اللي مختاره." : v > .98 ? "الصوت عالي زيادة. وطّيه من الميكسر." : ""; if (w && w.textContent !== t) w.textContent = t;
    } bar.dataset.v = v; bar.style.clipPath = `inset(0 0 0 ${(100 - Math.sqrt(v) * 100).toFixed(0)}%)`; } }

function linkProgram() {
  if (P.conn && P.conn.open) return;
  if (!M.peer || !M.peer.open || Date.now() - P.since < 5000) return;
  P.since = Date.now();
  if (P.conn) P.conn.close();
  const c = P.conn = M.peer.connect(slotId(M.room, "main"), { reliable: true });
  c.on("open", () => { if (M.air) c.send({ t: "main", uid: M.air }); if (!AIR.g) AIR.g = snapG(G); if (!AIR.duo) AIR.duo = duoOf(); if (!AIR.key) AIR.key = { ...KEY }; pushG(true); c.send(duoMsg()); c.send({ t: "mix", x: X }); c.send({ t: "key", k: AIR.key }); c.send({ t: "look", m: LOOK }); MON.sent = undefined; c.send({ t: "mon" }); if (mvOpen()) c.send({ t: "monhi", on: true }); linkSources(); renderCams(); });
  c.on("data", d => { if (P.conn === c && d && d.t === "lvl") return onLevels(d.l || {});
    if (P.conn === c && d && d.t === "mon-sdp") return monOffer(d.sdp).catch(() => {});
    if (P.conn === c && d && d.t === "stgd") return trFinish();
    if (P.conn === c && d && d.t === "stgo") return trRun();
    if (P.conn === c && d && d.t === "fps") { ST.fps = d.f; return paintStats(); }
    if (P.conn === c && d && d.t === "slots") { MON.slots = d.m || {}; return paintLive(); }
    if (P.conn === c && d && d.t === "state") { if (!M.air && d.uid) { M.air = d.uid; store.set("main", M.air); } P.live = d.live === undefined ? null : d.live; P.obs = !!d.obs; renderCams(); } });
  c.on("close", () => { if (P.conn === c) { trStop(true); P.conn = null; P.live = null; renderCams(); } });
}
const progUp = () => !!(P.conn && P.conn.open);
const isAir = uid => { if (progUp()) return M.air === uid || pipOn(uid) || keyOn(uid) || layOn(uid); const m = M.live.get(uid); return m && m.obs && m.obsAir !== null ? m.obsAir : M.air === uid; };
function ping(m) {
  const s = members[m.uid] || {};
  send(m, { t: "ping", ts: Date.now(), num: s.num, talking: (M.talking || RC.talk) && targets().includes(m), air: M.air === m.uid || pipOn(m.uid) || keyOn(m.uid) || layOn(m.uid), nxt: M.pvw === m.uid && progUp(), mon: M.air === m.uid || M.pvw === m.uid || pipOn(m.uid) });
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
  if (G.split && PREP) { if (!isSrc(uid)) M.sel = new Set([uid]); toCell(uid); return targetChanged(); }
  if (isSrc(uid)) { if (M.air !== uid) M.pvw = uid; return targetChanged(); }
  const again = M.sel.size === 1 && M.sel.has(uid) && (M.pvw === uid || M.air === uid);
  M.sel = new Set(again ? [] : [uid]);
  if (M.air !== uid) M.pvw = uid;
  targetChanged();
}
function commit(mix) { // المعاينة كلها بتطلع مرة واحدة: الكاميرا والجرافيك والترتيب
  const src = !!M.pvw && M.pvw !== M.air && avail(M.pvw);
  if (PREP) pushAll();
  SCA.id = scCur; if (src) { goLive(M.pvw, mix, true); if (G.split) { M.pvw = null; targetChanged(); } } else lastLine("التعديل طلع على الهوا");
  paintSc(); paintTake();
}
function take(mix) {
  if (TR.on) return mix ? trAuto(mix) : trFinish();
  if (!canTake()) return lastLine("جهّز حاجة في المعاينة الأول", true);
  if (mix && (!progUp() || (PREP && dirty()) || (AIR.g && AIR.g.split)) && trBegin()) return trAuto(mix);
  commit(mix);
}
const softMs = () => +$("mix-ms").value;
$("mix-kind").value = store.get("mixkind", "fade");
$("mix-kind").onchange = e => store.set("mixkind", e.target.value);
function paintMonitors() {
  for (const [id, uid] of [["pgm", M.air], ["pvw", pvwUid()]]) {
    const c = uid && avail(uid) && cards.get(uid), src = c && !c.img.hidden ? c.img.src : "", img = $(id + "-img");
    if (src && img.getAttribute("src") !== src) img.src = src;
    img.hidden = !src;
    $(id + "-name").textContent = (uid && members[uid] ? `${members[uid].num}  ${members[uid].name}` : label(uid)) + (id === "pvw" && uid && !M.pvw ? "، نفس اللي على الهوا" : "");
  }
  const pc = pipOn(M.pip) && avail(M.pip) && cards.get(M.pip), pi = $("pgm-pip"), R = pc ? duoRects({ ...duoMsg(), uid: M.pip }, M.air, barPct(AIR.g)) : null;
  for (const [im, b] of [[$("pgm-img"), R && R.a], [pi, R && R.b]]) Object.assign(im.style, b ? { position: "absolute", left: b[0] + "%", top: b[1] + "%", width: b[2] + "%", height: b[3] + "%", objectFit: b[4] } : { position: "", left: "", top: "", width: "", height: "", objectFit: "" });
  if (pc && !pc.img.hidden && pi.getAttribute("src") !== pc.img.src) pi.src = pc.img.src;
  pi.hidden = !(pc && !pc.img.hidden);
  paintTake(); paintLook();
  $("m-mon").classList.toggle("off", !progUp());
  $("pgm-note").hidden = progUp();
  if (progUp() && MON.sent !== pvwUid()) { MON.sent = pvwUid(); P.conn.send({ t: "pvw", uid: MON.sent }); }
  paintPvw(); paintLive(); if (AIR.g && !document.body.classList.contains("real")) drawLayers($("pgm-gfx"), AIR.g);
}

/* ---------- صورة متحركة للمعاينة ولكل الكاميرات، جاية من شاشة البث نفسها ---------- */
const MON = { pc: null, mv: null, slots: {}, sent: undefined };
async function monOffer(sdp) {
  if (MON.pc) MON.pc.close();
  const pc = MON.pc = new RTCPeerConnection(); let n = 0;
  pc.ontrack = e => {
    const st = new MediaStream([e.track]);
    if (n++ === 0) { MON.mv = st; for (const c of cards.values()) c.vid.srcObject = st; } else { $("pvw-live").srcObject = st; $("pvw-live").play().catch(() => {}); }
    for (const c of cards.values()) c.vid.play().catch(() => {});
    paintLive();
  };
  pc.onconnectionstatechange = () => { if (MON.pc === pc && ["failed", "closed"].includes(pc.connectionState)) { MON.mv = null; paintLive(); if (progUp()) P.conn.send({ t: "mon" }); } };
  await pc.setRemoteDescription({ type: "offer", sdp }); await pc.setLocalDescription(await pc.createAnswer()); await iceDone(pc);
  if (progUp()) P.conn.send({ t: "mon-sdp", sdp: pc.localDescription.sdp });
}
const iceDone = pc => new Promise(ok => { if (pc.iceGatheringState === "complete") return ok(); pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && ok()); setTimeout(ok, 1500); });
function paintLive() {
  const up = !!MON.mv && progUp();
  for (const [uid, c] of cards) {
    const i = MON.slots[uid], on = up && i !== undefined;
    if (on) Object.assign(c.vid.style, { left: -(i % 4) * 100 + "%", top: -(i >> 2) * 100 + "%" });
    c.vid.hidden = !on;
  }
  $("pvw-live").hidden = !(up && pvwUid() && MON.slots[pvwUid()] !== undefined);
  document.querySelectorAll("#m-mon .tl").forEach(t => { if (t.dataset.uid) tile(t, t.dataset.uid); }); lazyMulti();
}
/* صورة كاميرا جوه مربع عند المخرج: قطعة من الصورة المجمعة */
function tile(t, uid, w, h, fit, hq) {
  if (!t.firstChild) { t.className = "tl"; const d = document.createElement("div"), v = document.createElement("video"), im = document.createElement("img"); v.muted = v.playsInline = true; v.className = "mv"; im.alt = ""; d.append(im, v); t.append(d); }
  t.dataset.uid = uid; const d = t.firstChild, v = d.lastChild, i = MON.slots[uid], c = cards.get(uid), src = c && c.img.getAttribute("src"), im = d.firstChild;
  im.hidden = !src; if (src && im.getAttribute("src") !== src) im.src = src;
  if (w) { const k = w / h, wide = (k >= 1) !== (fit === "contain"); Object.assign(d.style, wide ? { width: "100%", height: 100 * k + "%" } : { width: 100 / k + "%", height: "100%" }); }
  if (hq !== undefined) t.dataset.hq = hq ? "1" : "";
  const big = t.dataset.hq && MON.mv && MON.sent === uid ? $("pvw-live").srcObject : null, st = big || MON.mv; // الخانة الأساسية بالجودة الأعلى
  if (v.srcObject !== st) { v.srcObject = st; if (st) v.play().catch(() => {}); }
  v.style.width = v.style.height = big ? "100%" : "";
  v.hidden = !MON.mv || i === undefined; if (!v.hidden) Object.assign(v.style, big ? { left: 0, top: 0 } : { left: -(i % 4) * 100 + "%", top: -(i >> 2) * 100 + "%" });
}
const camTile = main => (em, l) => { const uid = l.uid === "@" ? main() || "" : l.uid; let t = em.querySelector(".tl"); if (!t) { t = document.createElement("div"); em.append(t); } tile(t, uid, l.w, l.h, fitOf(uid, l, DOC.ratio), l.uid === "@" && main === pvwUid); };
let pvwKeyT = null, pvwKeyer = null; const pvwCut = document.createElement("canvas"); pvwCut.width = 320; pvwCut.height = 180;
function paintPvw() { // المعاينة = كل اللي هيطلع: الصورة والمصدر التاني والكروما والجرافيك
  const u = pvwUid(), show = !!u && avail(u), g = $("pvw-gfx"), two = show && DUO.on && DUO.uid && DUO.uid !== u && avail(DUO.uid), R = two ? duoRects({ ...DUO, page: DOC.ratio || 0 }, u, barPct(G)) : null, put = (e, b) => Object.assign(e.style, { left: b[0] + "%", top: b[1] + "%", width: b[2] + "%", height: b[3] + "%" });
  $("pvw-note").hidden = show || !!MUSIC.tryT || keysOn().length > 0;
  g.vidFor = camTile(pvwUid); if (!MUSIC.tryT) drawGfx(g, show || PREP ? { ...G, title: null, black: false } : { ...GFX0 });
  put($("pvw-live"), R ? R.a : [0, 0, 100, 100]); $("pvw-live").style.objectFit = R ? R.a[4] : "contain";
  $("pvw-duo").hidden = !two; if (two) { put($("pvw-duo"), R.b); tile($("pvw-duo").firstElementChild, DUO.uid, R.b[2], R.b[3]); }
  const key = KEY.on && KEY.uid && KEY.uid !== u && avail(KEY.uid); $("pvw-key").hidden = !key;
  if (key) { put($("pvw-key"), keyBox(KEY, barPct(G)) || [0, 0, 100, 100]);
    if (!pvwKeyT) pvwKeyT = setInterval(() => { const c = cards.get(KEY.uid), i = MON.slots[KEY.uid]; if ($("pvw-key").hidden) { clearInterval(pvwKeyT); pvwKeyT = null; return; } if (!c || i === undefined || !c.vid.videoWidth) return; const x = pvwCut.getContext("2d"), W = c.vid.videoWidth / 4, H = c.vid.videoHeight / 4; x.drawImage(c.vid, i % 4 * W, (i >> 2) * H, W, H, 0, 0, 320, 180); (pvwKeyer = pvwKeyer || makeKeyer($("pvw-key")))(pvwCut, 320, 180, KEY); }, 90); }
  if (!ED.drag) paintSel();
  paintScr();
}

/* ---------- التحويل: توزيعة المعاينة كلها بتدخل على اللايف بنعومة، بالزرار أو بشريط السحب ---------- */
const TR = { on: false, auto: 0, sig: "", lock: false };
function stgMsg() {
  const g = gDelta(PREP ? G : AIR.g, P.sent || {}, ["title", "black"]);
  return { t: "stg", uid: pvwUid() || null, g, duo: { ...(PREP ? duoOf() : AIR.duo || duoOf()), page: DOC.ratio || 0 }, key: { ...(PREP ? KEY : AIR.key || KEY) }, kind: $("mix-kind").value };
}
const trSig = () => { const m = stgMsg(); return JSON.stringify(m, (k, v) => (k === "assets" && v ? Object.keys(v) : v)); };
const canTake = () => (!!M.pvw && M.pvw !== M.air && avail(M.pvw)) || (PREP && dirty());
function trBegin() {
  if (TR.on) return true;
  if (G.title || G.black || !canTake()) return false;
  TR.on = true; TR.local = !progUp(); TR.sig = trSig(); if (TR.local) ghostOn(); else P.conn.send(stgMsg()); paintTake(); return true;
}
function trSync() { // عدّل في المعاينة والشريط في النص؟ التعديل يدخل مع الصورة
  if (!TR.on) return; const s = trSig(); if (s !== TR.sig) { TR.sig = s; if (TR.local) ghostDraw(); else P.conn.send(stgMsg()); }
}
/* شاشة اللايف مقفولة؟ الدمج يبان على شاشة الهوا هنا، وكل حاجة تشتغل زي ما هي */
let blendLays = [];
function ghostOn() {
  ghostOff(); const hosts = [document.querySelector(".mon.pgm .scr"), mvOpen() && MV.q(".mv-mon.air .scr")].filter(Boolean);
  blendLays = hosts.map(host => { const e = el("div", "ghost"), t = el("div"), d = el("div"), g = el("div"); d.append(el("div")); e.append(t, d, g); e.style.opacity = 0; host.append(e); g.vidFor = camTile(pvwUid); return { e, t, d, g }; });
  ghostDraw();
}
function ghostDraw() {
  const u = pvwUid(), two = !!u && DUO.on && DUO.uid && DUO.uid !== u && avail(DUO.uid), R = two ? duoRects({ ...DUO, page: DOC.ratio || 0 }, u, barPct(G)) : null, put = (e, b) => Object.assign(e.style, { left: b[0] + "%", top: b[1] + "%", width: b[2] + "%", height: b[3] + "%" });
  for (const { t, d, g } of blendLays) { const a = R ? R.a : [0, 0, 100, 100, "contain"]; put(t, a); t.hidden = !u || !avail(u); if (!t.hidden) tile(t, u, a[2], a[3], a[4]); d.hidden = !two; if (two) { put(d, R.b); tile(d.firstChild, DUO.uid, R.b[2], R.b[3]); } drawGfx(g, { ...G, title: null, black: false }); }
}
function ghostOff() { for (const x of blendLays) { redrawGfx.delete(x.g); x.e.remove(); } blendLays = []; }
function trBars(v, from) { for (const x of blendLays) x.e.style.opacity = v; for (const b of TR.bars()) if (b !== from) b.value = Math.round(v * 1000); for (const b of TR.bars()) b.style.setProperty("--p", v * 100 + "%"); }
TR.bars = () => [$("tbar"), MV.bar].filter(Boolean);
function trStop(cancel) {
  clearTimeout(TR.auto); cancelAnimationFrame(TR.raf); TR.auto = 0; const was = TR.on; TR.on = false; TR.wait = false;
  if (was && cancel && !TR.local && progUp()) P.conn.send({ t: "stg", off: 1 });
  if (cancel || !was) ghostOff(); else setTimeout(() => { if (!TR.on) ghostOff(); }, 250);
  if (!TR.held) trBars(0);
}
function trFinish() { if (!TR.on) return; const c = P.conn; trStop(); commit(0); if (!TR.local && c && c.open) c.send({ t: "stg", end: 1 }); paintTake(); }
function trDrag(v, bar) {
  if (TR.lock || TR.auto) return;
  if (!TR.on && !trBegin()) { TR.lock = true; bar.value = 0; return lastLine(G.title || G.black ? "وقّف التتر أو الشاشة السودا الأول" : "المعاينة زي اللايف بالظبط. اختار كاميرا أو غيّر التقسيم الأول", true); }
  trBars(v, bar);
  if (v >= .985) { TR.lock = true; TR.held = true; return trFinish(); }
  if (v <= .004) { TR.held = false; trStop(true); return paintTake(); }
  if (!TR.local) P.conn.send({ t: "pos", v });
}
function wireBar(bar) {
  const up = () => { TR.held = false; TR.lock = false; if (!TR.on) trBars(0); };
  bar.oninput = () => trDrag(bar.value / 1000, bar);
  bar.onchange = up; bar.addEventListener("pointerup", () => setTimeout(up, 30));
}
function trAuto(ms) { // من مكان ما الشريط واقف لحد الآخر
  if (TR.auto) return; const from = +$("tbar").value / 1000, left = Math.max(120, ms * (1 - from));
  TR.left = left; TR.from = from; if (TR.local) { TR.auto = setTimeout(trFinish, left + 40); trRun(); } else { P.conn.send({ t: "pos", v: 1, ms: left }); TR.auto = setTimeout(trFinish, left + 1500); } paintTake();
}
function trRun() { const t0 = performance.now(), f = () => { if (!TR.auto) return; const k = Math.min(1, (performance.now() - t0) / TR.left); trBars(TR.from + (1 - TR.from) * k); if (k < 1) TR.raf = requestAnimationFrame(f); }; f(); }
wireBar($("tbar"));

/* ---------- شاشة المخرج: كل المتوصلين والمعاينة واللايف في شاشة لوحدها ---------- */
const MV = { w: null, bar: null, live: false, sig: "" };
const mvOpen = () => !!(MV.w && !MV.w.closed);
$("m-multi").onclick = async () => {
  if (mvOpen()) return MV.w.focus();
  const w = MV.w = window.open("about:blank", "ava-multi", "popup,width=1280,height=720");
  if (!w) return lastLine("المتصفح منع الشاشة. اسمح بالنوافذ المنبثقة للموقع ودوس تاني", true);
  const d = w.document; d.title = "شاشة المخرج - AVA Bigol FOR Live"; d.documentElement.lang = "ar"; d.documentElement.dir = "rtl";
  const css = d.createElement("link"); css.rel = "stylesheet"; css.href = document.querySelector("link[rel=stylesheet]").href; d.head.append(css);
  d.body.className = "multi";
  d.body.innerHTML = '<section class="mv-top"><figure class="mv-mon air"><div class="scr"><div class="mv-t"></div><video class="mv-real" muted playsinline hidden></video><div class="mv-g"></div></div><figcaption><b>اللايف</b><span></span></figcaption></figure><figure class="mv-mon pvw"><div class="scr"><div class="mv-t"></div><div class="mv-d" hidden><div></div></div><canvas hidden></canvas><div class="mv-g"></div><div class="mv-c"></div></div><figcaption><b>المعاينة</b><span></span></figcaption></figure></section><section class="mv-ctl"><button class="key mv-mix">طلّع على اللايف</button><button class="key mv-cut">قطع فوري</button><label class="tb"><span>المعاينة</span><input type="range" min="0" max="1000" value="0" dir="ltr" aria-label="اسحب المعاينة على اللايف"><span>اللايف</span></label><button class="key mv-one" aria-pressed="false">الدوسة تطلع لايف على طول</button><button class="key mv-prev">الصفحة السابقة</button><button class="key mv-next">الصفحة التالية</button><button class="key mv-full">ملء الشاشة</button></section><section class="mv-lay"></section><section class="mv-in"><ul class="mv-src"></ul><div class="mv-no" hidden><b>مفيش كاميرات متوصلة</b><p>أول ما المصور يفتح اللينك ويشغّل الكاميرا، صورته هتظهر هنا. والـ PDF أو الفيديو ضيفه من «المصادر» في الشاشة الأساسية.</p><button class="key mv-inv">ضيف مصور</button></div></section><p class="mv-say" role="status" hidden></p>';
  const q = s => d.querySelector(s); MV.q = q; MV.sig = ""; MV.bar = q("input[type=range]"); wireBar(MV.bar);
  q(".mv-cut").onclick = () => take(0); q(".mv-mix").onclick = () => take(softMs());
  q(".mv-one").onclick = () => { MV.live = !MV.live; paintMulti(); };
  q(".mv-prev").onclick = () => $("d-prev").click(); q(".mv-next").onclick = () => $("d-next").click();
  q(".mv-full").onclick = () => { if (STUDIO) return STUDIO.multiFull(); d.fullscreenElement ? d.exitFullscreen() : d.documentElement.requestFullscreen().catch(() => {}); };
  q(".mv-inv").onclick = () => { window.focus(); $("m-invite").click(); };
  const [ga, gp] = d.querySelectorAll(".mv-g"); MV.ga = ga; MV.gp = gp; ga.vidFor = camTile(() => M.air); gp.vidFor = camTile(pvwUid);
  d.addEventListener("keydown", e => { if (e.target.tagName === "INPUT") return; if (["Space", "Enter"].includes(e.code)) { if (e.code === "Space") e.preventDefault(); } if (e.code === "F11") return; document.dispatchEvent(new KeyboardEvent("keydown", { code: e.code, key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, repeat: e.repeat, bubbles: true, cancelable: true })); });
  d.addEventListener("keyup", e => { if (e.target.tagName !== "INPUT") document.dispatchEvent(new KeyboardEvent("keyup", { code: e.code, key: e.key, bubbles: true })); });
  w.addEventListener("pagehide", mvShut); w.addEventListener("resize", () => { if (mvOpen()) lazyMulti(); });
  if (progUp()) P.conn.send({ t: "monhi", on: true });
  $("m-multi").setAttribute("aria-pressed", "true"); css.onload = lazyMulti; paintMulti();
};
function mvShut() { redrawGfx.delete(MV.ga); redrawGfx.delete(MV.gp); MV.w = MV.bar = null; if (progUp()) P.conn.send({ t: "monhi", on: false }); $("m-multi").setAttribute("aria-pressed", "false"); }
window.addEventListener("pagehide", () => { if (mvOpen()) MV.w.close(); });
function mvPick(uid) {
  if (!MV.live) return choose(uid);
  if (G.split && PREP) { choose(uid); return take(softMs()); }
  goLive(uid, softMs());
}
function mvTile(t, uid, ...a) { if (uid) tile(t, uid, ...a); t.style.visibility = uid && avail(uid) ? "" : "hidden"; }
function paintMulti() {
  if (!mvOpen() || !MV.q) return; const q = MV.q, d = MV.w.document, [ta, tp] = d.querySelectorAll(".mv-mon .scr > div:first-child"), [na, np] = d.querySelectorAll(".mv-mon figcaption span"), nm = u => (u ? srcName(u) : "");
  const real = $("m-mon").classList.contains("real") && $("pgm-live").srcObject, rv = q(".mv-real");
  if (rv.srcObject !== (real || null)) { rv.srcObject = real || null; if (real) rv.play().catch(() => {}); } rv.hidden = !real; MV.ga.hidden = !!real;
  mvTile(ta, M.air, 100, 100, "contain", false); if (!real && AIR.g) drawGfx(MV.ga, AIR.g);
  const u = pvwUid();  drawGfx(MV.gp, { ...G, title: null, black: false });
  const two = !!u && DUO.on && DUO.uid && DUO.uid !== u && avail(DUO.uid), R = two ? duoRects({ ...DUO, page: DOC.ratio || 0 }, u, barPct(G)) : null, md = q(".mv-d"), put = (e, b) => Object.assign(e.style, { left: b[0] + "%", top: b[1] + "%", width: b[2] + "%", height: b[3] + "%" });
  { const a = R ? R.a : [0, 0, 100, 100, "contain"]; mvTile(tp, u, a[2], a[3], a[4], true); put(tp, a); } md.hidden = !two; if (two) { put(md, R.b); tile(md.firstChild, DUO.uid, R.b[2], R.b[3]); }
  const kc = q("canvas"); kc.hidden = $("pvw-key").hidden; if (!kc.hidden) put(kc, keyBox(KEY, barPct(G)) || [0, 0, 100, 100]);
  na.textContent = [nm(M.air), progUp() ? "" : "شاشة اللايف مقفولة"].filter(Boolean).join("، "); np.textContent = [nm(u), PREP && dirty() ? "تعديل لسه ماطلعش" : ""].filter(Boolean).join("، ");
  const ok = canTake(); q(".mv-cut").disabled = !ok && !TR.on; q(".mv-mix").disabled = (!ok && !TR.on) || !!TR.auto; q(".mv-one").setAttribute("aria-pressed", String(MV.live));
  q(".mv-prev").hidden = q(".mv-next").hidden = !DOC.pages.length;
  const n = splitNo(), list = inputsOn(), cells = [...Array(n).keys()].map(cellUid), cols = Math.max(4, Math.ceil(Math.sqrt(list.length * 2)));
  q(".mv-src").style.setProperty("--n", cols); q(".mv-no").hidden = list.length > 0;
  const sig = JSON.stringify([list.map(x => [x, srcName(x), isAir(x), cells.indexOf(x)]), u, SP.cur, G.split && [G.split.lay, G.split.gap, barPct(G)], SC.map(c => [c.id, c.name]), scCur, SCA.id]);
  if (sig !== MV.sig) {
    MV.sig = sig;
    q(".mv-c").replaceChildren(...(n ? splitRects(G) : []).map((r, i) => { const b = el("button", i === SP.cur ? "cur" : ""), cu = cellUid(i); b.append(el("b", "", String(i + 1))); if (!cu || !avail(cu)) b.append(el("span", "", i === SP.cur ? "اختار كاميرا من تحت" : "فاضية")); b.setAttribute("aria-label", "الخانة " + (i + 1)); put(b, r); b.onclick = () => { SP.cur = i; paintScr(true); paintMulti(); }; return b; }));
    q(".mv-lay").replaceChildren(...layBtns(), ...SC.map(c => { const b = el("button", "key mv-sc" + (c.id === scCur ? " cur" : "") + (c.id === SCA.id ? " air" : ""), c.name); b.onclick = () => openScene(c, MV.live); return b; }));
    const ul = q(".mv-src"), old = new Map([...ul.children].map(x => [x.dataset.uid, x]));
    list.forEach((x, i) => {
      let li = old.get(x); if (!li) { li = el("li"); li.dataset.uid = x; const b = el("button"), t = el("div"); b.append(t, el("b"), el("em")); b.onclick = () => mvPick(x); b.ondblclick = () => { if (!MV.live && !(G.split && PREP)) goLive(x, softMs()); }; li.append(b); }
      old.delete(x); if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] || null);
      const c = cells.indexOf(x), inP = n ? c >= 0 : x === u; li.className = isAir(x) ? "air" : inP ? "pvw" : ""; const b = li.firstChild; b.children[1].textContent = srcName(x); b.children[2].textContent = [isAir(x) ? "على الهوا" : inP ? "في المعاينة" : "", c >= 0 ? "خانة " + (c + 1) : ""].filter(Boolean).join("، ");
    });
    for (const x of old.values()) x.remove();
  }
  for (const li of q(".mv-src").children) tile(li.firstChild.firstChild, li.dataset.uid, 100, 100, "contain", false);
}
const lazyMulti = lazy(paintMulti, 90);
every(700, () => { if (mvOpen() && !$("pvw-key").hidden) lazyMulti(); });
setInterval(() => { if (!mvOpen() || $("pvw-key").hidden) return; const k = MV.q("canvas"), s = $("pvw-key"); k.width = s.width; k.height = s.height; k.getContext("2d").drawImage(s, 0, 0); }, 100);

/* كروت الكاميرات */
function makeCard(uid) {
  const li = el("li"), pick = el("button", "pick"), img = el("img"), n = el("span", "n"), meta = el("span", "meta"), who = el("span", "who"), name = el("b"), st = el("span"), lamp = el("button", "lamp"), vid = el("video", "mv");
  vid.muted = true; vid.playsInline = true; vid.hidden = true; if (MON.mv) { vid.srcObject = MON.mv; vid.play().catch(() => {}); }
  img.alt = ""; img.hidden = true;
  who.append(name, st); pick.append(img, vid, n, meta, who); li.append(pick, lamp);
  const more = () => { M.sel.has(uid) ? M.sel.delete(uid) : M.sel.add(uid); targetChanged(); }; // Ctrl أو دوسة طويلة = أكتر من كاميرا
  pick.onclick = e => (e.ctrlKey || e.metaKey ? more() : choose(uid));
  pick.oncontextmenu = e => { e.preventDefault(); more(); };
  lamp.onclick = () => goLive(uid, softMs());
  return { li, pick, img, vid, n, meta, name, st, lamp };
}
let srcSig = "";
const lazyCams = lazy(() => renderCams(), 60), lazyMons = lazy(() => paintMonitors(), 200);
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
      else if (m.cam && !m.obs) st = STUDIO ? "بيوصل للبث…" : "شاشة اللايف مقفولة";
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
    const auto = !progUp() && !!m && m.obs && m.obsAir !== null;   // شاشة البث بتقولنا لوحدها
    c.lamp.disabled = auto || !m;
    c.lamp.textContent = air ? "على الهوا" : auto ? "مش على الهوا" : "حوّلها لايف";
  });
  $("m-empty").hidden = ids.length > 0;
  renderSources();
  if (M.on) { paintMonitors(); renderMixer(); }
  const srcs = [...S.items.keys(), ...M.live.keys()].join();
  if (srcs !== srcSig) { srcSig = srcs; if (M.on && !$("p-src").hidden) paintSrcTab(); }
  paintTarget();
}
function goLive(uid, mix = 0, full = false) {
  if (M.air === uid && progUp()) return;              // مايطفيش اللايف بدوسة غلط
  if (TR.on) trStop(true);
  const was = M.air; if (!full && SCA.id) { SCA.id = null; paintSc(); }
  if (uid === M.pip && was) { DUO.uid = was; AIR.duo = duoOf(); pushDuo(); }   // التاني بقى الأساسي: يبدلوا مع بعض
  if (progUp()) M.pvw = was && was !== uid ? was : M.pvw === uid ? null : M.pvw; // اللي نزل من الهوا يرجع للمعاينة
  setAir(M.air === uid ? null : uid, mix);
  lastLine(progUp() ? `${label(uid)} على الهوا` : STUDIO ? "شاشة البث لسه بتفتح…" : "شاشة اللايف مقفولة. افتحها من الكمبيوتر: «افتح شاشة اللايف»", !progUp());
}
function setAir(uid, mix = 0) {
  M.air = uid; store.set("main", uid); autoTag();
  if (progUp()) P.conn.send({ t: "main", uid, mix, kind: $("mix-kind").value });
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
    $(id).disabled = !src; $(id).setAttribute("aria-pressed", String(!!(on && src))); $(id).textContent = (on && src ? "شيل " : "اعرض ") + what; $(id.replace("logo", "del")).hidden = !src;
  }
  $("g-occon").setAttribute("aria-pressed", String(!!(G.occOn && G.occ))); $("g-occon").textContent = G.occOn && G.occ ? "شيل الاسم" : "اعرض الاسم";
  if (document.activeElement !== $("g-occ")) $("g-occ").value = G.occ;
  $("g-fx").value = G.fx; $("g-fx2").value = G.fx2; $("g-fxspeed").value = G.fxSpeed;
  $("g-size").value = G.logoSize; $("g-color").value = G.color;
  $("m-black").setAttribute("aria-pressed", String(G.black));
  $("g-tag").value = G.tagMode; $("g-clock").setAttribute("aria-pressed", String(!!G.clock)); $("g-clock").textContent = G.clock ? "شيل الساعة" : "اعرض الساعة";
  const b = G.bar || { on: false, label: "", text: "", move: true };
  if (document.activeElement !== $("g-bartext")) $("g-bartext").value = b.text; if (document.activeElement !== $("g-barlabel")) $("g-barlabel").value = b.label; $("g-barmove").value = b.move ? "1" : "0"; $("g-barsize").value = ["s", "l"].includes(b.size) ? b.size : "m";
  $("g-bar").setAttribute("aria-pressed", String(b.on)); $("g-bar").textContent = b.on ? "شيل الشريط" : "اعرض الشريط";
}
for (const i of ["g-barlabel", "g-bartext"]) $(i).oninput = () => { if (G.bar && G.bar.on) { clearTimeout(barT); barT = setTimeout(() => { G.bar = barNow(true); sendGfx(); }, 700); } };
$("g-form").onsubmit = e => {
  e.preventDefault();
  const n = $("g-name").value.trim(), t = $("g-title").value.trim();
  if (!n) return;
  people.push({ n, t }); store.set("people", people); $("g-name").value = $("g-title").value = ""; paintGfx();
};
// حذف الصورة خالص: من اللايف والتتر والبند المفتوح. دوستين عشان مايحصلش بالغلط
for (const [id, key] of [["g-del", "logo"], ["g-del3", "logo3"], ["g-del2", "logo2"]]) {
  const b = $(id), face = b.innerHTML; let t = null;
  const calm = () => { clearTimeout(t); b.dataset.sure = ""; b.innerHTML = face; };
  b.onclick = () => {
    if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "احذف؟"; t = setTimeout(calm, 3000); return; }
    calm(); G[key] = ""; G[key + "On"] = false; sendGfx();
  };
}
$("g-logo").onclick = () => { G.logoOn = !G.logoOn; sendGfx(); };
$("g-logo2").onclick = () => { G.logo2On = !G.logo2On; sendGfx(); };
$("g-logo3").onclick = () => { G.logo3On = !G.logo3On; sendGfx(); };
$("g-occon").onclick = () => { G.occ = $("g-occ").value.trim(); if (!G.occ) return $("g-occ").focus(); G.occOn = !G.occOn; sendGfx(); };
$("g-occ").onchange = () => { G.occ = $("g-occ").value.trim(); sendGfx(); };
for (const [id, key] of [["g-fx", "fx"], ["g-fx2", "fx2"], ["g-fxspeed", "fxSpeed"]]) $(id).onchange = e => { G[key] = e.target.value; sendGfx(); };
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
const tabBar = document.querySelector(".tabs") || document.createElement("div"), moreTabs = on => { tabBar.classList.toggle("all", on); $("m-more").setAttribute("aria-expanded", String(on)); if ($("m-more").lastElementChild) $("m-more").lastElementChild.textContent = on ? "أقل" : "أكتر"; store.set("moretabs", on); };
$("m-more").onclick = () => moreTabs(!tabBar.classList.contains("all")); moreTabs(store.get("moretabs", false));
document.addEventListener("pointerdown", e => { const o = $("m-opt"); if (o.open && !o.contains(e.target)) o.open = false; });
document.querySelectorAll("[data-tab]").forEach(b => { b.onclick = () => {
  document.querySelectorAll("[data-tab]").forEach(x => { x.setAttribute("aria-selected", String(x === b)); $(x.dataset.tab).hidden = x !== b; });
  if (M.on) { paintSrcTab(); listInputs().catch(() => {}); }
}; });
let recOn = false;
function paintClock() {
  if (!M.on) return;
  const live = typeof P.live === "number" && P.live > 0, c = $("m-live");
  c.hidden = !progUp(); c.classList.toggle("on", live);
  c.textContent = live ? "لايف " + mmss(Date.now() - P.live) : STUDIO ? "مش على اللايف" : "شاشة اللايف مفتوحة";
}
setInterval(paintClock, 1000);

const ST = { fps: null, cpu: null, free: null };
function paintStats() { // عداد الأداء
  const bit = (t, bad) => el("li", bad ? "bad" : "", t);
  $("m-stats").replaceChildren(...(ST.fps === null ? [] : [bit(ST.fps + " fps", ST.fps < 22)]), ...(ST.cpu === null ? [] : [bit("المعالج " + ST.cpu + "%", ST.cpu > 85)]), ...(ST.free === null ? [] : [bit("فاضي " + ST.free + " جيجا", ST.free < 8)]));
}
/* الأوامر */
function renderCues() {
  $("cue-grid").replaceChildren(...cues.map(c => { const b = el("button", "key", c.text); b.onclick = () => { fire(c); b.classList.add("on"); setTimeout(() => b.classList.remove("on"), 350); }; return b; }));
  $("rec-note").hidden = cues.some(c => clips.has(c.id));
}
let lastTimer = null;
function lastLine(text, warn) {
  if (RC.all.size) rcSay(text, warn);
  $("m-last").textContent = text; $("m-last").classList.toggle("warn", !!warn);
  if (mvOpen() && MV.q) { const e = MV.q(".mv-say"); e.textContent = text; e.hidden = !text; e.classList.toggle("warn", !!warn); clearTimeout(MV.say); MV.say = setTimeout(() => { e.hidden = true; }, 4000); } // الرسالة تبان في شاشة المخرج كمان
}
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
  if (e.shiftKey) { if (uid && M.live.has(uid)) goLive(uid, softMs()); return; }
  if (n === 0) M.sel.clear(); else if (!uid) return; else return choose(uid);
  targetChanged();
});
document.addEventListener("keyup", e => { if (e.code === "Space" && M.on && !typing()) { e.preventDefault(); release(); } });

/* الدعوة والإعدادات */
const baseUrl = () => location.href.split(/[?#]/)[0];
const inviteUrl = () => SITE + "camera/#r=" + M.room + packRelay();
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
  try { await navigator.share({ title: "AVA Bigol FOR Live", text: "افتح اللينك ودوس «شغّل الكاميرا»", url }); } catch { /* قفل المشاركة */ }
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
  if (k !== M.key) { stopTalk(); M.live.forEach(dropMember); store.set("key", M.key = k); M.room = await roomFromKey(k); connectMaster(); studioProgram(); renderCams(); }
  $("d-settings").close();
};
$("s-relaysave").onclick = () => {
  const text = $("s-relay").value.trim(), next = text ? parseRelay(text) : null;
  if (text && !next) { $("s-relaymsg").textContent = "النص ناقص. لازم يكون فيه turn: و username و credential."; return; }
  relay = next; store.set("relay", relay);
  stopTalk(); M.live.forEach(dropMember); P.conn = null; connectMaster(); studioProgram(); renderCams();
  $("s-relaymsg").textContent = relay ? "اتحفظ. ابعت لينك «ضيف مصور» من جديد، واقفل شاشة اللايف وافتحها." : "اتشال الريلاي.";
};
$("s-exit").onclick = () => {
  for (const m of M.live.values()) send(m, { t: "end" });
  M.on = false;
  setTimeout(() => location.replace(baseUrl()), 300);
};

/* ============================== المصور ============================== */
const L = { nxt: false, mon: false, cueId: "", miss: 0, on: false, room: "", uid: "", num: 0, cam: false, peer: null, conn: null, call: null, ctx: null, talking: false, air: false, ended: false, paused: false, seen: 0, since: 0, downAt: 0, alarms: 0, wasUp: false, vol: 100 };
const V = { why: "", peer: null, stream: null, facing: "environment", since: 0, err: false, opening: false };
// main = شاشة المين اللي المخرج بيبدّل عليها، cam = كاميرا لوحدها (اختياري)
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
    navigator.mediaSession.metadata = new MediaMetadata({ title: "أوامر المخرج شغالة", artist: "AVA Bigol FOR Live", artwork: [{ src: ROOT + "icons/camera-512.png", sizes: "512x512", type: "image/png" }] });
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
  else if (L.cam && pagePortrait() && !(R.phys % 180) && !(R.manual % 180)) b = "لف الموبايل بالعرض عشان الصورة تملى الشاشة";
  else if (L.cam) b = obsUp() ? "صورتك واصلة للبث " + linkRes() : "المخرج شايفك، ومستني شاشة البث تفتح";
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
    try { // تبديل من غير ما الصورة تقطع على البث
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
/* الموبايل نايم والشاشة واقفة (دوران الشاشة مقفول): نعرف من الحساس ونعدل الصورة عند المخرج والبث */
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

/* ============================== صفحة البث ============================== */
const O = { peer: null, conn: null, call: null, uid: "", air: null, badAt: 0 };
function startObs(room, n) {
  document.body.classList.add("obs");
  show("v-obs");
  const video = $("v-obs"), inObs = !!window.obsstudio;
  const hint = t => { $("obs-hint").textContent = t; $("obs-hint").hidden = inObs || !t; }; // وقت البث مايظهرش أي كلام على الهوا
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
  const cams = new Map(), box = $("v-main"), inObs = !!(window.obsstudio || window.studioOut);
  let main = store.get("prog." + room, null), active = null, peer = null, boss = null, fading = null, fadeT = null, live = null, pip = store.get("progpip." + room, null), x = { v: 100, mute: false, ch: {}, ...store.get("progmix." + room, {}) };
  const gfx = document.createElement("div"); box.append(gfx);
  let gNow = { ...GFX0, ...(window.studioOut ? {} : store.get("proggfx." + room, {})), title: null }, looks = store.get("proglook." + room, {});
  // مصدر فيديو جوه طبقة: نفس البث اللي واصل، من غير أي تحميل زيادة على الموبايل
  const vidIn = (em, l, mu, page) => {
    let v = em.querySelector("video"); if (!v) { v = document.createElement("video"); v.muted = v.autoplay = v.playsInline = true; em.append(v); }
    const uid = l.uid === "@" ? mu : l.uid, c = cams.get(uid), st = c ? c.video.srcObject : null, r = c ? +c.video.dataset.r || 0 : 0, side = r % 180 !== 0;
    if (v.srcObject !== st) { v.srcObject = st; if (st) v.play().catch(() => {}); }
    Object.assign(v.style, { width: side ? l.h + "cqh" : "100%", height: side ? l.w + "cqw" : "100%", transform: `translate(-50%,-50%) rotate(${r}deg)`, objectFit: fitOf(uid, l, page) }); wear(v, looks[uid]);
  };
  gfx.vidFor = (em, l) => vidIn(em, l, main, duo.page);
  const layUids = () => new Set(camLays(gNow).map(l => l.uid));
  drawGfx(gfx, gNow);
  /* صورة واحدة فيها كل الكاميرات، وصورة للمعاينة: للمخرج بس */
  let mon = null, pvw = null, frames = 0; const slots = new Map();
  const drawFit = (c, v, X0, Y0, W, H) => {
    const r = +v.dataset.r || 0, side = r % 180 !== 0, vw = side ? v.videoHeight : v.videoWidth, vh = side ? v.videoWidth : v.videoHeight, k = Math.min(W / vw, H / vh);
    c.save(); c.translate(X0 + W / 2, Y0 + H / 2); c.rotate(r * Math.PI / 180); c.drawImage(v, -v.videoWidth * k / 2, -v.videoHeight * k / 2, v.videoWidth * k, v.videoHeight * k); c.restore();
  };
  const slotMap = () => {
    let ch = false; for (const u of [...slots.keys()]) if (!cams.has(u)) { slots.delete(u); ch = true; }
    for (const [u, c] of cams) if (!slots.has(u) && c.video.videoWidth) { for (let i = 0; i < 16; i++) if (![...slots.values()].includes(i)) { slots.set(u, i); ch = true; break; } }
    if (ch && boss && boss.open) boss.send({ t: "slots", m: Object.fromEntries(slots) });
  };
  const startMon = async () => {
    if (mon) mon.pc.close(); else {
      const mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
      mon = { a: mk(1280, 720), b: mk(960, 540), n: 0 };
      const loop = () => {
        const A = mon.ca = mon.ca || mon.a.getContext("2d", { alpha: false }), B = mon.cb = mon.cb || mon.b.getContext("2d", { alpha: false }), t = performance.now();
        if ((pvw || mon.lit) && t - (mon.tb || 0) > 38) { mon.tb = t; const c = pvw && cams.get(pvw); mon.lit = !!c; B.fillStyle = "#000"; B.fillRect(0, 0, 960, 540); if (c && c.video.videoWidth) drawFit(B, c.video, 0, 0, 960, 540); }
        if (t - (mon.ta || 0) > 95) { mon.ta = t; for (const [u, i] of slots) { const c = cams.get(u); if (!c || !c.video.videoWidth) continue; const W = mon.a.width / 4, H = mon.a.height / 4, x0 = i % 4 * W, y0 = (i >> 2) * H; A.fillStyle = "#000"; A.fillRect(x0, y0, W, H); drawFit(A, c.video, x0, y0, W, H); } }
        requestAnimationFrame(loop);
      };
      loop(); mon.ta1 = mon.a.captureStream(10).getVideoTracks()[0]; mon.tb1 = mon.b.captureStream(25).getVideoTracks()[0];
    }
    const pc = mon.pc = new RTCPeerConnection();
    for (const [t, kbps] of [[mon.ta1, 2500], [mon.tb1, 3500]]) { const tr = pc.addTransceiver(t, { direction: "sendonly", sendEncodings: [{ maxBitrate: kbps * 1000 }] }); const q = tr.sender.getParameters(); q.degradationPreference = "maintain-resolution"; tr.sender.setParameters(q).catch(() => {}); }
    await pc.setLocalDescription(await pc.createOffer()); await iceDone(pc);
    if (mon.pc === pc && boss && boss.open) { boss.send({ t: "mon-sdp", sdp: pc.localDescription.sdp }); boss.send({ t: "slots", m: Object.fromEntries(slots) }); }
  };
  const count = () => { frames++; requestAnimationFrame(count); }; count();
  every(2000, () => { if (boss && boss.open) boss.send({ t: "fps", f: Math.min(60, Math.round(frames / 2)) }); frames = 0; });
  const report = () => { if (boss && boss.open) boss.send({ t: "state", uid: main, live, obs: !!window.obsstudio }); };
  // مصدر خارجي بيقول بدأ البث إمتى، والعداد عند المخرج يمشي عليه
  window.addEventListener("obsStreamingStarted", () => { live = Date.now(); store.set("since." + room, live); report(); });
  window.addEventListener("obsStreamingStopped", () => { live = 0; store.set("since." + room, 0); report(); });
  if (window.obsstudio && window.obsstudio.getStatus) try { window.obsstudio.getStatus(st => { if (st) { live = st.streaming ? store.get("since." + room, 0) || Date.now() : 0; report(); } }); } catch { /* نسخة قديمة */ }
  let softTc = .06, softTill = 0, anims = [];
  const soften = (tc, ms) => { softTc = tc; softTill = performance.now() + ms; };
  const veil = document.createElement("div"); veil.className = "veil"; box.append(veil);
  const go = (uid, mix, kind) => { // الصورة والصوت بيتنقلوا مع بعض
    clearTimeout(fadeT); anims.forEach(a => a.cancel()); anims = [];
    const next = cams.get(uid), prev = main, old = cams.get(prev);
    main = uid; store.set("prog." + room, main);
    for (const c of cams.values()) Object.assign(c.video.style, { transition: "none", opacity: 1, zIndex: 1 });
    fading = null;
    if (mix && prev !== uid && next && next.video.srcObject) {
      fading = prev; soften(mix / 3500, mix);
      const o = { duration: mix, easing: "ease-in-out", fill: "both" }, an = (e, k, x) => anims.push(e.animate(k, { ...o, ...x }));
      next.video.style.zIndex = 2;
      if (kind === "dip") { an(veil, [{ opacity: 0 }, { opacity: 1, offset: .45 }, { opacity: 1, offset: .55 }, { opacity: 0 }]); an(next.video, [{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1, offset: .5 }, { opacity: 1 }], { easing: "linear" }); }
      else if (kind === "slide") { an(next.video, [{ translate: "100vw 0" }, { translate: "0 0" }]); if (old) an(old.video, [{ translate: "0 0" }, { translate: "-100vw 0" }]); }
      else if (kind === "zoom") an(next.video, [{ opacity: 0, scale: 1.18 }, { opacity: 1, scale: 1 }]);
      else an(next.video, [{ opacity: 0 }, { opacity: 1 }]);
      fadeT = setTimeout(() => { fading = null; anims.forEach(a => a.cancel()); anims = []; next.video.style.zIndex = 1; paint(); }, mix + 60);
    }
    paint();
  };
  /* طبقة التحويل: توزيعة المعاينة كاملة فوق اللي على الهوا، وبتظهر على قد ما المخرج يسحب */
  let S2 = null, s2Last = null;
  const veil2 = document.createElement("div"); veil2.className = "veil v2"; box.append(veil2);
  const animKey = (a, root) => { const e = a.effect && a.effect.target; if (!e || !a.animationName) return ""; let p = "", x = e; while (x && x !== root) { p = (x.dataset.id || x.className.replace(/\b(on|free|bye)\b/g, "").trim() || x.tagName) + ">" + p; x = x.parentElement; } return p + a.animationName + (a.effect.pseudoElement || ""); };
  const syncAnims = (from, to) => { const m = new Map(from.getAnimations({ subtree: true }).map(a => [animKey(a, from), a])); for (const b of to.getAnimations({ subtree: true })) { const a = m.get(animKey(b, to)); if (a && a.currentTime !== null) b.currentTime = a.currentTime; } };
  const s2Uids = () => (S2 ? new Set([S2.uid, S2.two, S2.key.on ? S2.key.uid : null].filter(Boolean)) : new Set());
  const s2Kill = s => { if (!s) return; cancelAnimationFrame(s.raf); redrawGfx.delete(s.gfx); for (const v of s.el.querySelectorAll("video")) v.srcObject = null; const g = s.kc.getContext("webgl"), x = g && g.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); s.el.remove(); if (S2 === s) S2 = null; if (s2Last === s) s2Last = null; veil2.style.opacity = 0; };
  const s2Pos = v => {
    const s = S2, k = s.kind; s.v = v; veil2.style.opacity = 0; s.el.style.translate = s.el.style.scale = "";
    if (k === "dip") { s.el.style.opacity = v >= .5 ? 1 : 0; veil2.style.opacity = v < .5 ? v * 2 : 2 - v * 2; }
    else if (k === "slide") { s.el.style.opacity = 1; s.el.style.translate = (1 - v) * 100 + "vw 0"; }
    else { s.el.style.opacity = v; if (k === "zoom") s.el.style.scale = 1.18 - .18 * v; }
  };
  const s2Build = d => {
    if (s2Last) s2Kill(s2Last);
    let s = S2; const fresh = !s;
    if (fresh) {
      const e = document.createElement("div"); e.className = "stg"; const mk = () => { const v = document.createElement("video"); v.muted = v.autoplay = v.playsInline = true; e.append(v); return v; };
      s = S2 = { el: e, a: mk(), b: mk(), kc: document.createElement("canvas"), gfx: document.createElement("div"), v: 0, to: 0, ready: false, born: performance.now() };
      s.kc.className = "chroma"; e.append(s.kc, s.gfx); s.keyer = makeKeyer(s.kc); e.style.opacity = 0; box.append(e);
      s.gfx.vidFor = (em, l) => vidIn(em, l, S2 === s ? s.uid : main, s.page);
    }
    s.kind = d.kind; s.key = d.key || { on: false }; s.uid = d.uid; s.page = d.duo.page; const g = { ...gNow, ...d.g, title: null, black: false };
    s.g = g; const H = barPct(g); s.two = d.duo.on && d.duo.uid && d.duo.uid !== d.uid && cams.has(d.duo.uid) ? d.duo.uid : null; const R = s.two ? duoRects(d.duo, d.uid, H) : null;
    for (const [v, u, b] of [[s.a, s.uid, R && R.a], [s.b, s.two, R && R.b]]) {
      const c = cams.get(u), st = c ? c.video.srcObject : null; if (v.srcObject !== st) { v.srcObject = st; if (st) v.play().catch(() => {}); }
      const lk = looks[u] || {}; v.style.display = st ? "" : "none"; if (!c) continue; v.dataset.r = c.video.dataset.r || 0; v.dataset.f = lk.flip ? "1" : ""; v.dataset.box = b ? JSON.stringify(b) : ""; layVideo(v); wear(v, lk);
    }
    s.b.classList.toggle("pip", !!s.two && String(d.duo.lay)[0] === "c");
    drawGfx(s.gfx, g); if (fresh) syncAnims(gfx, s.gfx);
    if (fresh) { let last = 0; const f = t => {
      if (S2 !== s && s2Last !== s) return; s.raf = requestAnimationFrame(f); const k = s.key, kv = k.on && k.uid !== s.uid && cams.get(k.uid) && cams.get(k.uid).video;
      s.kc.hidden = !(kv && kv.videoWidth); if (!s.kc.hidden) { const kb = keyBox(k, barPct(s.g)), kj = kb ? JSON.stringify([...kb, "contain"]) : ""; if (s.kc.dataset.box !== kj) { s.kc.dataset.box = kj; layVideo(s.kc); } s.keyer(kv, kv.videoWidth, kv.videoHeight, { ...k, color: /^#[0-9a-f]{6}$/i.test(k.color) ? k.color : "#00b140" }); }
      if (S2 !== s) return;
      const dt = last ? Math.min(100, t - last) : 16; last = t;
      if (!s.ready) { s.ready = [...s.el.querySelectorAll("video")].every(v => !v.srcObject || v.style.display === "none" || v.readyState >= 2) || t - s.born > 700; if (!s.ready) return; }
      let v = s.v;
      if (s.ms) { s.t0 = s.t0 || t; const q = Math.min(1, (t - s.t0) / s.ms); v = s.from + (1 - s.from) * (s.from ? q : q * q * (3 - 2 * q)); if (q >= 1 && !s.told) { s.told = true; if (boss && boss.open) boss.send({ t: "stgd" }); } }
      else { v += (s.to - v) * Math.min(1, dt / 70); if (Math.abs(s.to - v) < .002) v = s.to; }
      if (v !== s.v) { s2Pos(v); gains(); }
    }; s.raf = requestAnimationFrame(f); }
  };
  const s2End = () => { const s = S2; if (!s) return; s2Pos(1); S2 = null; s2Last = s; soften(.05, 200); gains(); setTimeout(() => { if (s2Last !== s) return; syncAnims(s.gfx, gfx); setTimeout(() => { if (s2Last === s) s2Kill(s); }, 60); }, 1150); };
  // الصوت: كل مصدر على مفتاح لوحده، والكل على المفتاح الرئيسي
  const ax = new (window.AudioContext || window.webkitAudioContext)(), out = ax.createGain(), outMeter = ax.createAnalyser();
  // حد أقصى للصوت: مهما الميكسر علي، البث مايشوّشش
  const lim = ax.createDynamicsCompressor(), trim = ax.createGain(); lim.threshold.value = -4; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = .002; lim.release.value = .2; trim.gain.value = .78;
  out.connect(lim).connect(trim).connect(outMeter); outMeter.fftSize = 8192;
  if (!window.studioOut) outMeter.connect(ax.destination);
  else { // برنامج الويندوز: الصفحة دي هي البث نفسه
    const dest = ax.createMediaStreamDestination(); trim.connect(dest);
    const beat = document.createElement("i"); beat.className = "beat"; box.append(beat); // يخلي الصورة تتبعت بمعدل ثابت حتى لو الشاشة ساكنة
    let rec = null, cap = null, ending = null;
    window.listenOutput = on => { try { outMeter.disconnect(ax.destination); } catch { /* مش متوصل */ } if (on) outMeter.connect(ax.destination); };
    window.startOutput = async o => {
      cap = await navigator.mediaDevices.getDisplayMedia({ video: { width: o.w, height: o.h, frameRate: o.fps } });
      const mime = ["video/x-matroska;codecs=avc1.640028,opus", "video/x-matroska;codecs=avc1,opus", "video/webm;codecs=h264,opus", "video/webm;codecs=vp8,opus"].find(m => MediaRecorder.isTypeSupported(m));
      rec = new MediaRecorder(new MediaStream([cap.getVideoTracks()[0], dest.stream.getAudioTracks()[0]]), { mimeType: mime, videoBitsPerSecond: o.kbps * 1000, audioBitsPerSecond: 192000, videoKeyFrameIntervalDuration: 2000 });
      let line = Promise.resolve();
      rec.ondataavailable = e => { line = line.then(async () => { if (e.data.size) window.studioOut.chunk(await e.data.arrayBuffer()); }); };
      ending = new Promise(ok => { rec.onstop = () => line.then(ok); });
      return mime;
    };
    window.goOutput = () => rec.start(200);
    window.stopOutput = async () => { if (rec && rec.state !== "inactive") { rec.stop(); await ending; } if (cap) cap.getTracks().forEach(t => t.stop()); rec = cap = null; };
  }
  document.addEventListener("click", () => { ax.resume(); if (!inObs) { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); } });
  const wire = c => {
    if (c.au) { c.au.src.disconnect(); c.au.gain.disconnect(); c.au = null; }
    const a = c.video.srcObject ? c.video.srcObject.getAudioTracks() : [];
    if (!a.length) return;
    const src = ax.createMediaStreamSource(new MediaStream(a)), gain = ax.createGain(), an = ax.createAnalyser(), late = ax.createDelay(1);
    const one = ax.createGain(), low = ax.createBiquadFilter(), even = ax.createDynamicsCompressor();
    low.type = "highpass"; low.frequency.value = 10; even.ratio.value = 1; even.threshold.value = 0; even.knee.value = 0; even.attack.value = .01; even.release.value = .4;
    gain.gain.value = 0; an.fftSize = 8192; src.connect(late).connect(low).connect(one).connect(even).connect(gain).connect(an).connect(out); c.au = { src, gain, an, late, one, low, even };
  };
  let titleOn = null;
  let duo = store.get("progduo." + room, {}), leaving = null, leaveT = null, barH = barPct(store.get("proggfx." + room, {}));
  const pipShown = uid => !!main && uid !== main && (uid === pip || uid === leaving) && !!(cams.get(uid) && cams.get(uid).video.srcObject);
  const setBox = (v, b) => { const t = b ? JSON.stringify(b) : ""; if ((v.dataset.box || "") !== t) { v.dataset.box = t; layVideo(v); } };
  const glide = () => { for (const c of cams.values()) if (c.video.classList.contains("on")) { c.video.classList.add("glide"); setTimeout(() => c.video.classList.remove("glide"), 900); } };
  /* الكروما: كارت الشاشة بيشيل اللون من المصدر ويرسم الباقي فوق الهوا */
  let key = { on: false };
  const kc = document.createElement("canvas"); kc.className = "chroma"; kc.hidden = true; box.append(kc);
  const keyShown = uid => key.on && key.uid === uid && uid !== main, keyer = makeKeyer(kc);
  let keyRun = false;
  const drawKey = () => {
    const c = key.on && cams.get(key.uid), v = c && c.video, show = !!v && v.videoWidth > 0 && key.uid !== main;
    kc.hidden = !show;
    if (!key.on) { keyRun = false; return; }
    if (show) {
      const b = keyBox(key, barH); setBox(kc, b ? [...b, "contain"] : null);
      if (kc.dataset.r !== (v.dataset.r || "0")) applyRot(kc, +v.dataset.r || 0);
      keyer(v, v.videoWidth, v.videoHeight, key);
    }
    requestAnimationFrame(drawKey);
  };
  const setKeyer = k => { key = { ...k, color: /^#[0-9a-f]{6}$/i.test(k.color) ? k.color : "#00b140" }; if (key.on && !keyRun) { keyRun = true; drawKey(); } if (!key.on) kc.hidden = true; paint(); };
  const gains = () => {
    out.gain.setTargetAtTime(x.mute ? 0 : x.v / 100, ax.currentTime, .03);
    const tc = performance.now() < softTill ? softTc : .06;
    const nx = s2Uids(), mv = S2 ? S2.v : 0; // الصوت بيتنقل مع الصورة على قد السحبة
    for (const [uid, c] of cams) if (c.au) {
      const h = chan(x, uid), cur = uid === main || pipShown(uid) || keyShown(uid) ? 1 : 0, on = h.mode === "on" ? 1 : h.mode === "follow" ? (S2 ? cur * (1 - mv) + (nx.has(uid) ? mv : 0) : cur) : 0, u = c.au;
      u.late.delayTime.setTargetAtTime(Math.min(.8, h.d / 1000), ax.currentTime, .05);
      if (u.mono !== !!h.mono) { u.mono = !!h.mono; u.one.channelCount = h.mono ? 1 : 2; u.one.channelCountMode = h.mono ? "explicit" : "max"; }
      u.low.frequency.value = h.even ? 80 : 10; u.even.threshold.value = h.even ? -26 : 0; u.even.ratio.value = h.even ? 3.5 : 1; u.even.knee.value = h.even ? 12 : 0;
      u.gain.gain.setTargetAtTime(on && !(titleOn && titleOn.music && uid !== "s-music") ? on * h.v / 100 : 0, ax.currentTime, tc); // موسيقى التتر لوحدها، وبعدها الصوت يرجع بهدوء
    }
  };
  const peak = an => { const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b); let k = 0; for (const v of b) k = Math.max(k, Math.abs(v)); return +k.toFixed(3); };
  every(150, () => {
    if (!boss || !boss.open || ![...cams.values()].some(c => c.au)) return;
    const l = { "*": peak(outMeter) }; for (const [uid, c] of cams) if (c.au) l[uid] = peak(c.au.an);
    boss.send({ t: "lvl", l });
  });
  const paint = () => {
    gains();
    const sec = pip && pip !== main && cams.has(pip) ? pip : leaving && cams.has(leaving) ? leaving : null, R = main && sec && cams.get(sec).video.srcObject ? duoRects({ ...duo, uid: sec }, main, barH) : null;
    const inLay = layUids(); if (inLay.size) for (const em of gfx.querySelectorAll(".lay[data-type=cam] em")) { const l = camLays(gNow).find(x => x.id === em.parentNode.dataset.id); if (l) gfx.vidFor(em, l); }
    for (const [uid, c] of cams) {
      const lk = looks[uid] || {}; wear(c.video, lk); if ((c.video.dataset.f || "") !== (lk.flip ? "1" : "")) { c.video.dataset.f = lk.flip ? "1" : ""; layVideo(c.video); }
      const small = pipShown(uid), on = uid === main || small, was = c.video.dataset.pip === "1";
      if (was !== small) {
        c.video.dataset.pip = small ? "1" : ""; c.video.classList.remove("glide");
        if (small) c.video.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out" }); else c.video.style.zIndex = 1;
      }
      setBox(c.video, small ? R.b : R && (uid === main || uid === fading) ? R.a : null);
      c.video.classList.toggle("pip", small && String(duo.lay)[0] === "c");
      if (small) { c.video.style.zIndex = 3; if (!c.video.classList.contains("glide")) c.video.style.transition = "none"; }
      c.video.classList.toggle("on", on || uid === fading); c.video.classList.toggle("warm", uid === pvw && !on && uid !== fading); c.video.muted = true; // اللي في المعاينة صاحي وجاهز
      if (on && c.video.paused) c.video.play().catch(() => {});
      const air = (on || keyShown(uid) || inLay.has(uid)) && active !== false;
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
          if (d.t === "mon") startMon().catch(() => {});
          if (d.t === "mon-sdp" && mon) mon.pc.setRemoteDescription({ type: "answer", sdp: d.sdp.replace(/(a=fmtp:\d+ [^\r\n]*)/g, "$1;x-google-start-bitrate=3000;x-google-min-bitrate=1200") }).catch(() => {});
          if (d.t === "pvw") { pvw = d.uid || null; paint(); }
          if (d.t === "look" && d.m) { looks = d.m; store.set("proglook." + room, looks); paint(); }
          if (d.t === "main") go(d.uid || null, Math.max(0, Math.min(3000, +d.mix || 0)), d.kind);
          if (d.t === "stg") { if (d.end) s2End(); else if (d.off) { s2Kill(S2); gains(); } else if (d.g && d.duo) s2Build(d); }
          if (d.t === "pos" && S2) { if (d.ms) { S2.ms = Math.min(5000, +d.ms); S2.from = S2.v; S2.t0 = 0; boss.send({ t: "stgo" }); } else S2.to = Math.max(0, Math.min(1, +d.v || 0)); }
          if (d.t === "monhi" && mon) { mon.a.width = d.on ? 1600 : 1280; mon.a.height = d.on ? 900 : 720; const sd = mon.pc.getSenders()[0], p = sd && sd.getParameters(); if (p && p.encodings[0]) { p.encodings[0].maxBitrate = d.on ? 5e6 : 25e5; sd.setParameters(p).catch(() => {}); } }
          if (d.t === "key" && d.k) setKeyer(d.k);
          if (d.t === "pip") {
            const old = pip, before = JSON.stringify([pip, duo]); pip = d.uid || null; duo = { lay: d.lay || "cl", sz: d.sz, page: d.page, box: Array.isArray(d.box) ? d.box : null };
            store.set("progpip." + room, pip); store.set("progduo." + room, duo);
            if (before === JSON.stringify([pip, duo])) return;
            clearTimeout(leaveT); leaving = null; soften(.25, 900); const drag = old === pip && duo.box;
            if (old && old !== pip && old !== main && cams.has(old)) { // بيخرج بهدوء
              leaving = old; cams.get(old).video.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, fill: "forwards" });
              leaveT = setTimeout(() => { const v = cams.get(old) && cams.get(old).video; leaving = null; glide(); paint(); if (v) v.getAnimations().forEach(a => a.cancel()); }, 450);
            } else { if (!drag) glide(); paint(); }
          }
          if (d.t === "mix" && d.x && d.x.ch) { x = { v: 100, mute: false, ...d.x }; store.set("progmix." + room, x); gains(); }
          if (d.t === "gfx" && d.g) {
            gNow = { ...(d.part ? gNow : GFX0), ...d.g }; if (!window.studioOut) store.set("proggfx." + room, gNow); drawGfx(gfx, gNow);
            const t = gNow.title || null; if (!!t !== !!titleOn) soften(.5, 3000); titleOn = t; barH = barPct(gNow); paint();
          }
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
      call.on("stream", s => { if (c.call !== call) return; try { for (const x of call.peerConnection.getReceivers()) if (x.track.kind === "video") x.jitterBufferTarget = 90; } catch { /* متصفح قديم */ } c.badAt = 0; c.video.srcObject = s; c.video.play().catch(() => {}); wire(c); paint(); });
      call.answer(undefined, { sdpTransform: d => d.replace(/useinbandfec=1/g, "useinbandfec=1;stereo=1;sprop-stereo=1") });   // ستيريو كامل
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
    if (mon) slotMap();
    paint();
  });
}

/* ============================== تحكم المخرج من الموبايل ==============================
   الكمبيوتر هو اللي شغال، والموبايل ريموت: بيشوف نفس الصور ويبعت نفس الأوامر. الكود السري بيتبعت جوه الاتصال المشفر بس. */
const rcToken = () => { let t = store.get("rctoken", ""); if (!validCode(t, 16)) store.set("rctoken", t = randomCode(16)); return t; };
const rcUrl = () => SITE + "remote/#rm=" + M.room + "." + rcToken() + packRelay();
function rcAccept(conn) {
  let r = null; const late = setTimeout(() => { if (!r) conn.close(); }, 9000);
  conn.on("data", d => {
    if (!d || typeof d !== "object") return;
    if (!r) {
      if (d.t !== "hi") return; clearTimeout(late);
      if (d.k !== rcToken()) { conn.send({ t: "no" }); return setTimeout(() => conn.close(), 400); }
      if (RC.all.size >= 4) { conn.send({ t: "full" }); return setTimeout(() => conn.close(), 400); }
      r = { conn, seen: Date.now(), sent: "", g: null, a: null, th: {} }; RC.all.add(r); lastLine("موبايل المخرج اتصل"); rcPaint(); rcPush(); rcVideo(r); return;
    }
    r.seen = Date.now(); if (d.t === "ping") return conn.send({ t: "pong" });
    if (d.t === "sdp" && r.pc && typeof d.sdp === "string") return r.pc.setRemoteDescription({ type: "answer", sdp: d.sdp }).catch(() => {});
    if (d.t === "video") return rcVideo(r);
    if (d.t === "do") { try { rcDo(r, String(d.a), d.v); } catch { /* أمر غلط */ } lazyRc(); }
  });
  const gone = () => { clearTimeout(late); if (r && RC.all.delete(r)) { rcTalk(r, false); if (r.held && TR.on && !TR.auto) trStop(true); if (r.pc) r.pc.close(); if (r.src) r.src.disconnect(); lastLine("موبايل المخرج فصل", true); rcPaint(); } };
  conn.on("close", gone); conn.on("error", gone); if (conn.on) conn.on("iceStateChanged", s => { if (s === "failed" || s === "closed") gone(); }); r && (r.gone = gone); conn.rcGone = gone;
}
function rcTalk(r, on) {
  if (on && !targets().length) return lastLine(M.live.size ? "الكاميرا المختارة مش متصلة أو مكتومة" : "مفيش كاميرات متصلة", true);
  if (!r.gate) return; r.talk = on; r.gate.gain.setTargetAtTime(on ? 1 : 0, M.ctx.currentTime, .01);
  RC.talk = [...RC.all].some(x => x.talk); route(); for (const m of M.live.values()) ping(m);
}
const rcSay = (text, warn) => { for (const r of RC.all) if (r.conn.open) r.conn.send({ t: "say", x: text, w: !!warn }); };
const num = (v, a, b) => { v = Number(v); if (!Number.isFinite(v)) throw 0; return Math.max(a, Math.min(b, v)); };
function rcDo(r, a, v) {
  const src = u => { u = String(u); if (!avail(u)) throw 0; return u; };
  if (a === "pick") choose(src(v));
  else if (a === "live") { if (G.split && PREP) { choose(src(v)); take(softMs()); } else goLive(src(v), softMs()); }
  else if (a === "split") { if (v === "" || Object.hasOwn(SPLITS, v)) setSplit(v); }
  else if (a === "cell") { SP.cur = Math.floor(num(v, 0, Math.max(0, splitNo() - 1))); paintScr(true); }
  else if (a === "take") take(softMs());
  else if (a === "cut") take(0);
  else if (a === "bar") { v = num(v, 0, 1); r.held = v > 0 && v < .985; $("tbar").value = Math.round(v * 1000); trDrag(v, $("tbar")); }
  else if (a === "barup") { r.held = false; TR.held = false; TR.lock = false; if (!TR.on) trBars(0); }
  else if (a === "show") { const [k, on] = v; if (SHOWS.some(s => s[0] === k) || layers().some(l => l.id === k)) { toggleShow(k, !!on); if ($("sr-msg").textContent) lastLine($("sr-msg").textContent, true); } }
  else if (a === "bartext") { $("sr-bar").value = String(v).slice(0, 300); $("sr-bar").oninput({ target: $("sr-bar") }); }
  else if (a === "spk") { for (const [id, x, n] of [["sr-n", v[0], 40], ["sr-t", v[1], 60]]) { $(id).value = String(x || "").slice(0, n); $(id).oninput({ target: $(id) }); } }
  else if (a === "scene") { const c = SC.find(x => x.id === v); if (c) openScene(c); }
  else if (a === "black") $("m-black").click();
  else if (a === "mute") { X.mute = !X.mute; sendMix(); renderMixer(true); }
  else if (a === "doc") $(v > 0 ? "d-next" : "d-prev").click();
  else if (a === "cue") { const c = cues.find(x => x.id === v); if (c) fire(c); }
  else if (a === "sel") { M.sel = new Set(v && members[v] ? [String(v)] : []); targetChanged(); }
  else if (a === "talk") rcTalk(r, !!v);
  else if (a === "rec" && STUDIO) $("m-rec").click();
  else if (a === "golive" && STUDIO && !outBusy) { if (v && !outOn) RC.start(); else if (!v && outOn) RC.stop(); }
  else if (a === "drop") $("pvw-drop").click();
}
function rcState() {
  const inP = splitNo() ? [...Array(splitNo()).keys()].map(cellUid) : [pvwUid() || ""];
  return { t: "st", prof: PROF.cur, air: M.air, pvw: pvwUid() || null, up: progUp(), studio: !!STUDIO, can: canTake() || TR.on, busy: !!TR.auto, bar: +$("tbar").value, on: TR.on,
    src: inputsOn().map(u => ({ u, n: srcName(u), air: isAir(u), p: inP.indexOf(u), s: M.live.get(u) ? !!M.live.get(u).stale : false, b: M.live.get(u) && typeof M.live.get(u).bat === "number" ? M.live.get(u).bat : null })),
    lay: G.split ? G.split.lay : "", cells: inP, cur: SP.cur, dirty: PREP && dirty(), black: !!G.black, title: !!G.title, mute: !!X.mute, rec: recOn, live: outOn, wait: outBusy, since: (P.live || 0) || recSinceOf(), doc: DOC.pages.length ? [DOC.n + 1, DOC.pages.length] : null, ratio: DOC.ratio || 0,
    shows: [...SHOWS.map(([k, n]) => [k, n, swOn[k] ? swOn[k]() : !!G[BUILT[k].on], k === "bar" || k === "lt" || k === "tag" || !BUILT[k].has || !!BUILT[k].has()]), ...layers().map(l => [l.id, nameOf(l.id), !l.off, true])], bart: (G.bar && G.bar.text) || "", spk: [spk.n, spk.t],
    sc: SC.map(c => [c.id, c.name, c.id === scCur, c.id === SCA.id]), cues: cues.map(c => [c.id, c.text]), sel: [...M.sel], cams: Object.keys(members).filter(u => M.live.has(u)).map(u => [u, label(u) + " " + members[u].name]), slots: MON.mv ? MON.slots : {}, duo: [duoOf(), AIR.duo || duoOf()], look: LOOK };
}
const recSinceOf = () => (typeof recSince === "undefined" ? 0 : recSince) || 0;
function rcPush() {
  if (!RC.all.size || !M.on) return; const st = rcState(), sig = JSON.stringify(st);
  for (const r of RC.all) {
    if (!r.conn.open) continue;
    const g = snapG(G), a = snapG(AIR.g), dg = gDelta(g, r.g), da = gDelta(a, r.a); r.g = g; r.a = a;
    if (Object.keys(dg).length || Object.keys(da).length) r.conn.send({ t: "gfx", g: dg, a: da });
    if (sig !== r.sent) { r.sent = sig; r.conn.send(st); }
  }
}
RC.push = lazy(rcPush, 60);
/* الصورة: كل الكاميرات في صورة واحدة، وصورة اللايف. نفس اللي عند المخرج على الكمبيوتر */
const rcTracks = () => { const t = st => (st && st.getVideoTracks().find(x => x.readyState === "live")) || null; return [t(MON.mv), $("m-mon").classList.contains("real") ? t($("pgm-live").srcObject) : null]; };
async function rcVideo(r) {
  const tr = rcTracks(); r.vkey = tr.map(t => (t ? t.id : "")).join(); if (r.pc) r.pc.close(); if (r.src) { r.src.disconnect(); r.src = null; }
  const pc = r.pc = new RTCPeerConnection(peerOpts().config || { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] }), kinds = [];
  pc.addTransceiver("audio", { direction: "recvonly" }); kinds.push("mic");
  tr.forEach((t, i) => { if (!t) return; kinds.push(i ? "pgm" : "mv"); const x = pc.addTransceiver(t, { direction: "sendonly", sendEncodings: [i ? { maxBitrate: 2e6, scaleResolutionDownBy: 2, maxFramerate: 25 } : { maxBitrate: 16e5, maxFramerate: 12 }] }); try { const p = x.sender.getParameters(); p.degradationPreference = "maintain-framerate"; x.sender.setParameters(p).catch(() => {}); } catch { /* قديم */ } });
  pc.ontrack = e => { // صوت المخرج من الموبايل للمصورين
    const st = new MediaStream([e.track]); r.keep = new Audio(); r.keep.muted = true; r.keep.srcObject = st; r.keep.play().catch(() => {});
    r.src = M.ctx.createMediaStreamSource(st); r.gate = M.ctx.createGain(); r.gate.gain.value = 0; r.src.connect(r.gate).connect(M.bus);
  };
  await pc.setLocalDescription(await pc.createOffer()); await iceDone(pc);
  if (r.pc === pc && r.conn.open) r.conn.send({ t: "sdp", sdp: pc.localDescription.sdp, k: kinds });
}
async function rcThumbs() { // شاشة اللايف مقفولة: صور متتابعة بدل الفيديو
  if (MON.mv || !RC.all.size) return;
  for (const [u, c] of cards) { const s = c.img.getAttribute("src"); if (!s || c.img.hidden) continue; let b = null; for (const r of RC.all) { if (r.th[u] === s || !r.conn.open || (r.conn.dataChannel && r.conn.dataChannel.bufferedAmount > 3e5)) continue; r.th[u] = s; try { b = b || await (await fetch(s)).arrayBuffer(); r.conn.send({ t: "th", u, b }); } catch { /* الصورة اتغيرت */ } } }
}
function rcPaint() { const n = RC.all.size; $("m-phone").classList.toggle("up", n > 0); $("rc-now").textContent = n ? (n === 1 ? "موبايل واحد متصل دلوقتي" : n + " موبايلات متصلة دلوقتي") : "مفيش موبايل متصل"; }
if (APP === "director") {
  every(1000, () => { if (!RC.all.size) return; rcPush(); rcThumbs(); const k = rcTracks().map(t => (t ? t.id : "")).join(); for (const r of [...RC.all]) { if (Date.now() - r.seen > 9000) { const c = r.conn; c.rcGone(); c.close(); } else if (r.vkey !== undefined && r.vkey !== k) rcVideo(r).catch(() => {}); } });
  $("m-phone").onclick = () => { const q = qrcode(0, relay ? "L" : "M"); q.addData(rcUrl()); q.make(); $("rc-qr").innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); rcPaint(); $("d-phone").showModal(); };
  $("rc-copy").onclick = () => copy(rcUrl(), $("rc-copy"));
  $("rc-new").onclick = () => { store.set("rctoken", randomCode(16)); for (const r of [...RC.all]) { r.conn.send({ t: "no" }); const c = r.conn; setTimeout(() => { c.rcGone(); c.close(); }, 300); } $("d-phone").close(); $("m-phone").click(); };
}

/* ---------- الموبايل نفسه ---------- */
const Q = { room: "", token: "", peer: null, conn: null, st: null, g: { ...GFX0 }, a: { ...GFX0 }, pc: null, mic: null, micT: null, tab: "cams", direct: false, last: 0, bar: false, imgs: {} };
const qDo = (a, v) => { if (Q.conn && Q.conn.open) Q.conn.send({ t: "do", a, v }); else qSay("مش متصل بالكمبيوتر", true); };
const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch { /* مش مدعوم */ } };
function qSay(t, w) { const e = $("rc-say"); e.textContent = t; e.hidden = !t; e.classList.toggle("warn", !!w); clearTimeout(Q.sayT); Q.sayT = setTimeout(() => { e.hidden = true; }, 3500); }
function qNet(t, ok) { $("rc-net").textContent = t; $("rc-net").classList.toggle("ok", !!ok); $("v-rc").classList.toggle("off", !ok); }
function startRemote(room, token) {
  Q.room = room; Q.token = token; show("v-rc"); keepScreenOn(); qNet("بيتصل بالكمبيوتر…"); qTab("cams");
  if (Q.peer) return qLink();
  const mk = () => { const p = Q.peer = new Peer(peerOpts()); p.on("open", qLink); autoReconnect(p, () => Q.peer === p); p.on("error", e => { if (e.type === "peer-unavailable") { qNet("البرنامج مقفول على الكمبيوتر"); Q.conn = null; } if (p.destroyed) setTimeout(() => { if (Q.peer === p) mk(); }, 3000); }); };
  mk();
  every(1000, () => { if (Q.stop) return; if (Q.conn && Q.conn.open) { Q.conn.send({ t: "ping" }); if (Date.now() - Q.last > 8000) { qNet("الاتصال قطع، بيرجع…"); Q.conn.close(); Q.conn = null; } } if (!Q.conn || (!Q.conn.open && Date.now() - Q.since > 9000)) qLink(); qClock(); });
}
function qLink() {
  if (!Q.peer || !Q.peer.open || Q.stop || (Q.conn && Q.conn.open)) return; if (Q.conn) { const o = Q.conn; Q.conn = null; o.close(); }
  const c = Q.conn = Q.peer.connect(masterId(Q.room), { reliable: true, metadata: { rc: 1 } }); Q.since = Q.last = Date.now();
  c.on("open", () => { Q.last = Date.now(); c.send({ t: "hi", k: Q.token }); });
  c.on("data", d => {
    if (Q.conn !== c || !d) return; Q.last = Date.now();
    if (d.t === "no") { Q.stop = true; store.set("rm", ""); show("v-rjoin"); $("rj-err").textContent = "الكود ده اتغير. افتح الكود الجديد من البرنامج على الكمبيوتر."; }
    else if (d.t === "full") qNet("فيه 4 موبايلات متصلين خلاص");
    else if (d.t === "gfx") { Object.assign(Q.g, d.g); Object.assign(Q.a, d.a); lazyQ(); }
    else if (d.t === "st") { Q.st = d; qNet("متصل", true); MON.slots = d.slots || {}; DOC.ratio = d.ratio; lazyQ(); }
    else if (d.t === "say") qSay(d.x, d.w);
    else if (d.t === "sdp") qVideo(d).catch(() => {});
    else if (d.t === "th") { const o = Q.imgs[d.u], s = URL.createObjectURL(new Blob([d.b], { type: "image/jpeg" })); Q.imgs[d.u] = s; const im = new Image(); im.src = s; cards.set(d.u, { img: im }); lazyQ(); if (o) setTimeout(() => URL.revokeObjectURL(o), 1500); }
  });
  c.on("close", () => { if (Q.conn === c) { Q.conn = null; if (!Q.stop) qNet("الاتصال قطع، بيرجع…"); } });
}
async function qVideo(d) {
  if (Q.pc) Q.pc.close(); const pc = Q.pc = new RTCPeerConnection(peerOpts().config || { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] }); let n = 0; const vids = d.k.filter(k => k !== "mic"); MON.mv = null; $("rc-real").srcObject = null;
  pc.ontrack = e => { const k = vids[n++], st = new MediaStream([e.track]); if (k === "mv") MON.mv = st; else { $("rc-real").srcObject = st; $("rc-real").play().catch(() => {}); } lazyQ(); };
  await pc.setRemoteDescription({ type: "offer", sdp: d.sdp }); const a = pc.getTransceivers()[0]; a.direction = "sendonly"; Q.micT = a; if (Q.mic) await a.sender.replaceTrack(Q.mic).catch(() => {});
  await pc.setLocalDescription(await pc.createAnswer()); await iceDone(pc); if (Q.pc === pc && Q.conn && Q.conn.open) Q.conn.send({ t: "sdp", sdp: pc.localDescription.sdp });
  pc.onconnectionstatechange = () => { if (Q.pc === pc && pc.connectionState === "failed") setTimeout(() => { if (Q.pc === pc && Q.conn && Q.conn.open) Q.conn.send({ t: "video" }); }, 2500); };
}
function qTab(k) { Q.tab = k; document.querySelectorAll("#rc-tabs button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.k === k))); document.querySelectorAll("#rc-body > section").forEach(s => { s.hidden = s.id !== "rp-" + k; }); lazyQ(); }
const qBtn = (cls, text, fn) => { const b = el("button", cls, text); b.onclick = fn; return b; };
const qList = (id, sig, make) => { const e = $(id), s = JSON.stringify(sig); if (e.dataset.sig === s) return; e.dataset.sig = s; e.replaceChildren(...make()); };
function qPaint() {
  const s = Q.st; if (!s) return; const real = $("rc-real").srcObject, nm = u => (s.src.find(x => x.u === u) || {}).n || "";
  const has = u => !!u && s.src.some(x => x.u === u), put = (e, b) => Object.assign(e.style, { left: b[0] + "%", top: b[1] + "%", width: b[2] + "%", height: b[3] + "%" });
  const mon = (host, u, g, duo, on) => { const [t, d, x] = [...host.children].slice(0, 3); x.hidden = !on; t.hidden = !on || !has(u); d.hidden = true; if (!on) return; const two = has(u) && duo.on && has(duo.uid) && duo.uid !== u, R = two ? duoRects({ ...duo, page: s.ratio }, u, barPct(g)) : null, a = R ? R.a : [0, 0, 100, 100, "contain"];
    put(t, a); if (!t.hidden) tile(t, u, a[2], a[3], a[4]); if (two) { d.hidden = false; put(d, R.b); tile(d.firstChild, duo.uid, R.b[2], R.b[3]); } x.vidFor = camTile(() => u); drawGfx(x, { ...GFX0, ...g, title: null }); };
  mon($("rc-air"), s.air, Q.a, s.duo[1], !real); $("rc-real").hidden = !real; mon($("rc-pvw"), s.pvw, { ...Q.g, black: false }, s.duo[0], true);
  $("rc-airn").textContent = s.title ? "التتر شغال" : s.black ? "شاشة سودا" : nm(s.air); $("rc-pvwn").textContent = s.dirty ? "تعديل لسه ماطلعش" : nm(s.pvw);
  $("rc-prof").textContent = s.prof; $("rc-take").disabled = !s.can || s.busy; $("rc-cut").disabled = !s.can; if (!Q.bar) { $("rc-bar").value = s.bar; $("rc-bar").style.setProperty("--p", s.bar / 10 + "%"); }
  if (Q.tab === "cams") {
    qList("rc-src", s.src.map(x => x.u), () => s.src.map(x => { const b = el("button"); b.dataset.u = x.u; b.append(el("div"), el("b"), el("em")); b.onclick = () => { buzz(15); qDo(Q.direct ? "live" : "pick", x.u); }; return b; }));
    for (const b of $("rc-src").children) { const x = s.src.find(y => y.u === b.dataset.u); if (!x) continue; b.className = x.air ? "air" : x.p >= 0 ? "pvw" : ""; tile(b.children[0], x.u, 100, 100, "contain"); b.children[1].textContent = x.n; b.children[2].textContent = [x.air ? "لايف" : x.p >= 0 ? "معاينة" : "", s.lay && x.p >= 0 ? x.p + 1 : "", x.s ? "الاتصال ضعيف" : x.b !== null && x.b <= 20 ? "بطارية " + x.b + "%" : ""].filter(Boolean).join(" "); }
    $("rc-none").hidden = s.src.length > 0; $("rc-doc").hidden = !s.doc; if (s.doc) $("rc-docn").textContent = `${s.doc[0]} من ${s.doc[1]}`;
  }
  if (Q.tab === "scr") {
    qList("rc-lay", s.lay, () => [["", { n: "شاشة كاملة", c: [[0, 0, 100, 100]] }], ...Object.entries(SPLITS)].map(([id, L]) => { const b = qBtn("lay-b", undefined, () => qDo("split", id)), d = el("div"); b.setAttribute("aria-pressed", String(id === s.lay)); d.append(...L.c.map((r, i) => { const x = el("i", "", String(i + 1)); put(x, r); return x; })); b.append(d, el("span", "", L.n)); return b; }));
    $("rc-cellh").hidden = !s.lay; qList("rc-cells", s.lay ? [s.cells, s.cur, s.src.map(x => x.n)] : 0, () => (s.lay ? s.cells.map((u, i) => { const b = qBtn("key" + (i === s.cur ? " cur" : ""), undefined, () => { qDo("cell", i); qTab("cams"); }); b.append(el("b", "", String(i + 1)), el("span", "", nm(u) || "فاضية")); return b; }) : []));
    qList("rc-sc", s.sc, () => s.sc.map(([id, n, cur, air]) => qBtn("key" + (air ? " air" : cur ? " cur" : ""), n, () => qDo("scene", id)))); $("rc-scn").hidden = s.sc.length > 0;
  }
  if (Q.tab === "gfx") {
    qList("rc-shows", s.shows, () => s.shows.map(([k, n, on, h]) => { const li = el("li"), l = el("label", "sw"), c = el("input"); c.type = "checkbox"; c.checked = on && h; c.disabled = !h; c.onchange = () => qDo("show", [k, c.checked]); l.append(c, el("span", "", n + (h ? "" : " (ضيفه من الكمبيوتر)"))); li.append(l); return li; }));
    for (const [id, v] of [["rc-bart", s.bart], ["rc-n", s.spk[0]], ["rc-t", s.spk[1]]]) if (document.activeElement !== $(id)) $(id).value = v;
  }
  if (Q.tab === "cues") {
    qList("rc-to", [s.cams, s.sel], () => [qBtn("key" + (s.sel.length ? "" : " cur"), "كل المصورين", () => qDo("sel", null)), ...s.cams.map(([u, n]) => qBtn("key" + (s.sel.includes(u) ? " cur" : ""), n, () => qDo("sel", u)))]);
    qList("rc-cues", s.cues, () => s.cues.map(([id, t]) => qBtn("key", t, () => { buzz(20); qDo("cue", id); })));
  }
  if (Q.tab === "more") { $("rc-black").setAttribute("aria-pressed", String(s.black)); $("rc-mute").setAttribute("aria-pressed", String(s.mute)); $("rc-mute").textContent = s.mute ? "الصوت مكتوم. دوس يرجع" : "اكتم صوت اللايف"; $("rc-rec").hidden = $("rc-golive").hidden = !s.studio; $("rc-web").hidden = s.studio; $("rc-rec").textContent = s.rec ? "وقّف التسجيل" : "سجّل على الكمبيوتر"; $("rc-rec").setAttribute("aria-pressed", String(s.rec)); if (!Q.sure) $("rc-golive").textContent = s.wait ? "ثانية واحدة…" : s.live ? "وقّف اللايف" : "ابدأ اللايف"; $("rc-golive").disabled = s.wait; }
  qClock();
}
function qClock() { const s = Q.st; if (!s) return; $("rc-live").hidden = !s.live && !s.rec; $("rc-live").textContent = (s.live ? "لايف " : "تسجيل ") + (s.since ? mmss(Date.now() - s.since) : ""); }
const lazyQ = lazy(() => qPaint(), 30);
if (APP === "remote") {
  document.querySelectorAll("#rc-tabs button").forEach(b => { b.onclick = () => qTab(b.dataset.k); });
  const bar = $("rc-bar"); let next = null, timer = 0;
  const flush = () => { timer = 0; if (next !== null) { qDo("bar", next); next = null; timer = setTimeout(flush, 45); } };
  bar.oninput = () => { const v = bar.value / 1000; Q.bar = true; bar.style.setProperty("--p", v * 100 + "%"); if (v >= .985 && !Q.hit) { Q.hit = true; buzz(30); } next = v; if (!timer) flush(); };
  const up = () => { if (!Q.bar) return; if (next !== null) { qDo("bar", next); next = null; } qDo("barup"); Q.hit = false; setTimeout(() => { Q.bar = false; lazyQ(); }, 350); };
  bar.onchange = up; for (const n of ["pointerup", "touchend", "pointercancel"]) bar.addEventListener(n, () => setTimeout(up, 20));
  $("rc-take").onclick = () => { buzz(30); qDo("take"); }; $("rc-cut").onclick = () => { buzz(30); qDo("cut"); };
  $("rc-direct").onchange = e => { Q.direct = e.target.checked; };
  $("rc-dp").onclick = () => qDo("doc", -1); $("rc-dn").onclick = () => qDo("doc", 1);
  $("rc-bart").onchange = e => qDo("bartext", e.target.value); for (const i of ["rc-n", "rc-t"]) $(i).onchange = () => qDo("spk", [$("rc-n").value, $("rc-t").value]);
  $("rc-black").onclick = () => qDo("black"); $("rc-mute").onclick = () => qDo("mute"); $("rc-rec").onclick = () => qDo("rec");
  $("rc-golive").onclick = () => { if (!Q.sure) { Q.sure = setTimeout(() => { Q.sure = 0; lazyQ(); }, 3500); $("rc-golive").textContent = "متأكد؟ دوس تاني"; return; } clearTimeout(Q.sure); Q.sure = 0; qDo("golive", !Q.st.live); };
  $("rc-out").onclick = () => { store.set("rm", ""); Q.stop = true; if (Q.conn) Q.conn.close(); show("v-rjoin"); };
  for (const f of document.querySelectorAll("#rc-mon figure")) f.onclick = () => { const m = $("rc-mon"), k = f.dataset.k; m.dataset.big = m.dataset.big === k ? "" : k; setTimeout(refit, 60); };
  const talk = $("rc-talk"); let held = false;
  const on = async e => { e.preventDefault(); if (held) return; held = true; if (!Q.mic) { talk.textContent = "اسمح بالميكروفون…"; try { Q.mic = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).getAudioTracks()[0]; if (Q.micT) await Q.micT.sender.replaceTrack(Q.mic); } catch { held = false; talk.textContent = "دوس واتكلم مع المصورين"; return qSay("الميكروفون مرفوض. اسمح بيه من إعدادات المتصفح", true); } } if (!held) { talk.textContent = "دوس واتكلم مع المصورين"; return; } Q.mic.enabled = true; buzz(20); qDo("talk", true); talk.classList.add("on"); talk.textContent = "بتتكلم… سيب لما تخلص"; };
  const off = () => { if (!held) return; held = false; talk.classList.remove("on"); talk.textContent = "دوس واتكلم مع المصورين"; if (Q.mic) { qDo("talk", false); setTimeout(() => { if (!held) Q.mic.enabled = false; }, 150); } };
  talk.addEventListener("pointerdown", on); for (const n of ["pointerup", "pointercancel", "lostpointercapture"]) talk.addEventListener(n, off); talk.oncontextmenu = e => e.preventDefault(); document.addEventListener("visibilitychange", () => { if (document.hidden) off(); else keepScreenOn(); });
}

/* ============================== البداية ============================== */
document.querySelectorAll("[data-close]").forEach(b => { b.onclick = () => b.closest("dialog").close(); });
document.querySelectorAll("[data-home]").forEach(b => { b.onclick = () => { history.replaceState(null, "", baseUrl()); show("v-join"); }; });
$("m-start").onclick = async () => { await startMaster(); if (M.on && svc !== PROF.cur) await useProfile(svc).catch(() => lastLine("الإعدادات مافتحتش. اختارها من فوق", true)); };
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
  if (APP === "home" && location.hash === "#view") {     // شاشة العرض التانية في برنامج الويندوز
    document.body.classList.add("obs"); show("v-obs");
    window.viewStart = async () => { const v = $("v-obs"); v.muted = true; v.srcObject = await navigator.mediaDevices.getDisplayMedia({ video: { width: 1920, height: 1080, frameRate: 30 } }); await v.play(); };
    return;
  }
  if (APP === "home") {                                 // اللينكات القديمة تروح لبرنامج المصور
    if (validCode(invited, 8)) return location.replace(ROOT + "camera/" + location.hash);
    return show("v-home");
  }
  if (APP === "director") return show("v-mstart");
  if (APP === "remote") {
    const [rm, k] = String(p.get("rm") || store.get("rm", "")).split("."); if (!validCode(rm || "", 8) || !validCode(k || "", 16)) return show("v-rjoin");
    store.set("rm", rm + "." + k); history.replaceState(null, "", baseUrl()); return startRemote(rm, k);
  }
  if (validCode(invited, 8)) openShooter(invited);
  else if (validCode(room, 8)) openShooter(room);
  else show("v-join");
}
// زرار التنزيل بيظهر لما المتصفح يسمح
let installer = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installer = e; document.querySelectorAll("[data-install]").forEach(b => { b.hidden = false; }); });
window.addEventListener("appinstalled", () => document.querySelectorAll("[data-install]").forEach(b => { b.hidden = true; }));
document.querySelectorAll("[data-install]").forEach(b => { b.onclick = async () => { if (!installer) return; installer.prompt(); await installer.userChoice; installer = null; b.hidden = true; }; });
window.addEventListener("hashchange", () => { if (APP === "remote" ? /rm=/.test(location.hash) : !M.on && !L.on) location.reload(); });
boot();
if ("serviceWorker" in navigator && location.protocol === "https:" || location.hostname === "localhost") navigator.serviceWorker.register(ROOT + "sw.js", { scope: ROOT }).catch(() => {});
if (STUDIO) startMaster();                             // البرنامج يفتح على غرفة التحكم بآخر إعدادات
