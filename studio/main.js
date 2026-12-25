"use strict";
/* AVA Bigol FOR Live: برنامج الويندوز.
   - نافذة المخرج: نفس صفحة director
   - نافذة خفية بترسم البث النهائي 1920x1080 (صفحة المين نفسها)
   - المتصفح بيضغط الصورة H.264، و ffmpeg يرفعها على يوتيوب وفيسبوك ويسجل نسخة */
const { app, BrowserWindow, protocol, ipcMain, session, safeStorage, desktopCapturer, net, dialog, shell, powerSaveBlocker, screen, Menu } = require("electron");
const path = require("path"), fs = require("fs"), { spawn } = require("child_process"), { pathToFileURL } = require("url");

const DEV = !app.isPackaged, ORIGIN = "app://talky";
const WEB = DEV ? path.join(__dirname, "..") : path.join(process.resourcesPath, "web");
const FFMPEG = DEV ? process.env.TALKY_FFMPEG || require("ffmpeg-static") : path.join(process.resourcesPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const BASE = {
  yt: (DEV && process.env.TALKY_YT) || "rtmps://a.rtmps.youtube.com:443/live2/",
  fb: (DEV && process.env.TALKY_FB) || "rtmps://live-api-s.facebook.com:443/rtmp/"
};
let viewer = null, director = null, program = null, web = null, pick = null, out = null;

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { if (director) { if (director.isMinimized()) director.restore(); director.focus(); } });

/* ---------- الملفات والأذونات ---------- */
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
function serve(req) {
  const u = new URL(req.url);
  let p = decodeURIComponent(u.pathname); if (p.endsWith("/")) p += "index.html";
  const file = path.normalize(path.join(WEB, p));
  if (u.host !== "talky" || !file.startsWith(path.normalize(WEB + path.sep))) return new Response("", { status: 404 });
  if (DEV && process.env.TALKY_CONFIG && p === "/config.js") return new Response(process.env.TALKY_CONFIG, { headers: { "content-type": TYPES[".js"] } });
  try { return new Response(fs.readFileSync(file), { headers: { "content-type": TYPES[path.extname(file)] || "application/octet-stream" } }); } catch { return new Response("", { status: 404 }); }
}
const isOurs = wc => { try { return new URL(wc.getURL()).origin === ORIGIN || wc.getURL().startsWith(ORIGIN + "/"); } catch { return false; } };
const fromDirector = e => director && e.sender === director.webContents && e.senderFrame === director.webContents.mainFrame;
const fromProgram = e => program && e.sender === program.webContents && e.senderFrame === program.webContents.mainFrame;

function lockDown(win) { // روابط البرنامج ماتخرجش بره، والخارجي يفتح في المتصفح
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(ORIGIN + "/")) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
}

let multi = null, multiFar = false;                  // شاشة المخرج
function createDirector() {
  director = new BrowserWindow({ width: 1440, height: 860, minWidth: 980, minHeight: 600, backgroundColor: "#15171b", show: false, title: "AVA Bigol FOR Live", icon: path.join(WEB, "icons/director-512.png"),
    webPreferences: { preload: path.join(__dirname, "preload-director.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  lockDown(director);
  director.webContents.setWindowOpenHandler(({ url, frameName }) => { // شاشة المخرج بس هي اللي بتفتح جوه البرنامج
    if (frameName === "ava-multi" && url === "about:blank") {
      const here = screen.getDisplayMatching(director.getBounds()), busy = viewer && screen.getDisplayMatching(viewer.getBounds()).id, d = screen.getAllDisplays().find(x => x.id !== here.id && x.id !== busy);
      multiFar = !!d; const b = (d || here).workArea, k = d ? 1 : .85;
      return { action: "allow", overrideBrowserWindowOptions: { x: Math.round(b.x + b.width * (1 - k) / 2), y: Math.round(b.y + b.height * (1 - k) / 2), width: Math.round(b.width * k), height: Math.round(b.height * k), minWidth: 900, minHeight: 560, parent: undefined, autoHideMenuBar: true, backgroundColor: "#14161a", title: "شاشة المخرج", icon: path.join(WEB, "icons/director-512.png"), webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } } };
    }
    if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" };
  });
  director.webContents.on("did-create-window", w => {
    multi = w; if (multiFar) w.maximize(); w.webContents.setWindowOpenHandler(() => ({ action: "deny" })); w.webContents.on("will-navigate", e => e.preventDefault());
    w.webContents.on("before-input-event", (e, i) => { if (i.type === "keyDown" && i.key === "F11") { e.preventDefault(); w.setFullScreen(!w.isFullScreen()); } if (i.type === "keyDown" && i.key === "Escape" && w.isFullScreen()) w.setFullScreen(false); });
    w.on("closed", () => { if (multi === w) multi = null; });
  });
  director.once("ready-to-show", () => { director.maximize(); director.show(); });
  director.on("close", e => {
    if (!out) return;
    const r = dialog.showMessageBoxSync(director, { type: "warning", buttons: ["كمّل البث", "وقّف البث واقفل"], defaultId: 0, cancelId: 0, title: "البث شغال", message: "البث أو التسجيل لسه شغال. تقفل البرنامج؟" });
    if (r === 0) e.preventDefault();
  });
  director.on("closed", () => { director = null; if (viewer) viewer.destroy(); if (multi) multi.destroy(); stopOut().then(() => { YT.end(); return Promise.race([YT.flush(), new Promise(r => setTimeout(r, 6000))]); }).catch(() => {}).finally(() => app.quit()); });
  director.loadURL(ORIGIN + "/director/");
}

// 960x540 بكثافة 2 = صورة 1920x1080 كاملة حتى لو شاشة اللاب أصغر
let small = false;                                  // وضع 720p للأجهزة الضعيفة
function openProgram(hash) {
  if (program) { program.destroy(); program = null; }
  program = new BrowserWindow({ width: 960, height: 540, useContentSize: true, show: false, frame: false, skipTaskbar: true, focusable: false, enableLargerThanScreen: true, backgroundColor: "#000000",
    webPreferences: { preload: path.join(__dirname, "preload-program.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, offscreen: { deviceScaleFactor: small ? 4 / 3 : 2 } } });
  const w = program;
  w.webContents.setFrameRate(30);
  lockDown(w);
  w.webContents.on("render-process-gone", () => { if (program === w) { status({ error: "شاشة البث وقفت ورجعت تاني." }); const w = out && wants(out); stopOut().then(() => openProgram(hash)).then(() => { if (w && (w.record || w.yt || w.fb || w.x)) setTimeout(() => startOut(w).catch(() => {}), 4000); }); } });
  return w.loadURL(ORIGIN + "/index.html" + hash).then(() => { w.webContents.stopPainting(); /* الصورة بتتاخد بطريقة تانية، والنسخ ده كان بيبطّأ الجهاز */ if (viewer) viewer.webContents.executeJavaScript("viewStart()", true).catch(() => {}); if (director) director.webContents.executeJavaScript("window.studioMonitor && studioMonitor()", true).catch(() => {}); });
}

/* ---------- اللايف مكبّر على أي شاشة موصولة ---------- */
const displays = () => { const here = director ? screen.getDisplayMatching(director.getBounds()).id : 0; return screen.getAllDisplays().map(d => ({ id: String(d.id), w: Math.round(d.bounds.width * d.scaleFactor), h: Math.round(d.bounds.height * d.scaleFactor), here: d.id === here })); };
async function project(id) {
  if (viewer) { viewer.close(); return false; }
  if (!program) return false;
  const d = screen.getAllDisplays().find(x => String(x.id) === id) || screen.getPrimaryDisplay();
  const w = viewer = new BrowserWindow({ ...d.bounds, frame: false, show: false, skipTaskbar: true, backgroundColor: "#000000", webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  lockDown(w);
  w.webContents.on("before-input-event", (e, i) => { if (i.type === "keyDown" && ["Escape", "F11"].includes(i.key)) w.close(); }); // Esc يقفلها
  w.on("closed", () => { if (viewer === w) viewer = null; if (director) director.webContents.send("projector", false); });
  await w.loadURL(ORIGIN + "/index.html#view");
  w.setBounds(d.bounds); w.show(); w.setFullScreen(true);
  await w.webContents.executeJavaScript("viewStart()", true);
  return true;
}

/* ---------- يوتيوب أو صفحة ويب كمصدر ---------- */
function openWeb(input) {
  let url; try { url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input); } catch { throw new Error("اللينك مش مظبوط."); }
  if (!/^https?:$/.test(url.protocol)) throw new Error("اللينك مش مظبوط.");
  const h = url.hostname.replace(/^(www|m)\./, ""), id = h === "youtu.be" ? url.pathname.slice(1) : /^(youtube\.com|music\.youtube\.com)$/.test(h) ? url.searchParams.get("v") || (url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/) || [])[1] : null;
  const target = id && /^[\w-]{6,20}$/.test(id) ? "https://www.youtube.com/embed/" + id + "?autoplay=1&rel=0&playsinline=1" : url.href;
  if (web) web.destroy();
  web = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, title: "مصدر: يوتيوب أو صفحة", autoHideMenuBar: true, backgroundColor: "#000000", webPreferences: { partition: "persist:web", contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  const w = web;
  w.setMenu(null);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.setAudioMuted(false);
  w.on("closed", () => { if (web === w) { web = null; if (director) director.webContents.send("web-closed"); } });
  return w.loadURL(target, { httpReferrer: "https://andriafransis.github.io/" }).catch(e => { if (e.code !== "ERR_ABORTED") { if (web === w) w.destroy(); throw new Error("الصفحة مافتحتش. راجع اللينك والنت."); } });
}

/* ---------- مفاتيح البث: مشفرة بحساب الويندوز ---------- */
const keyFile = () => path.join(app.getPath("userData"), "keys.json");
const readKeys = () => { try { return JSON.parse(fs.readFileSync(keyFile(), "utf8")); } catch { return {}; } };
const getKey = n => { try { const k = readKeys()[n]; return k ? safeStorage.decryptString(Buffer.from(k, "base64")) : ""; } catch { return ""; } };
function setKey(n, v) {
  if (!["yt", "fb", "x"].includes(n)) return;
  const all = readKeys(); v = String(v || "").trim();
  if (n === "fb" && v.includes("/rtmp/")) v = v.slice(v.lastIndexOf("/rtmp/") + 6);           // لو لصق لينك السيرفر ومعاه المفتاح
  if (!v) delete all[n];
  else {
    if (/\s/.test(v) || v.length > 600) throw new Error("المفتاح فيه مسافات أو ناقص. انسخه تاني.");
    if (n === "x" && !/^rtmps?:\/\/[^/]+\/.+/i.test(v)) throw new Error("لازم يبدأ بـ rtmp:// أو rtmps:// ومعاه المفتاح في آخره.");
    if (!safeStorage.isEncryptionAvailable()) throw new Error("الويندوز مش سامح بتشفير المفتاح على الجهاز ده.");
    all[n] = safeStorage.encryptString(v).toString("base64");
  }
  fs.writeFileSync(keyFile(), JSON.stringify(all), { mode: 0o600 });
}
/* قناة يوتيوب المربوطة بالحساب */
const ytFile = () => path.join(app.getPath("userData"), "youtube.json");
const YT = require("./youtube.js")({
  load: () => { try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(ytFile()))); } catch { return null; } },
  save: o => { if (!o) return fs.rmSync(ytFile(), { force: true }); if (!safeStorage.isEncryptionAvailable()) throw new Error("الويندوز مش سامح بحفظ الربط على الجهاز ده."); fs.writeFileSync(ytFile(), safeStorage.encryptString(JSON.stringify(o)), { mode: 0o600 }); },
  fetch: (u, o) => net.fetch(u, o), open: u => (DEV && process.env.TALKY_TEST ? net.fetch(u).catch(() => {}) : shell.openExternal(u)),
  base: DEV && process.env.TALKY_GAPI ? JSON.parse(process.env.TALKY_GAPI) : {}
});
let ytUrl = "", ytLive = null, ytT = null;
async function goLiveOut(o) {
  if (out && out.dests.length) return;
  ytUrl = ""; ytLive = null;
  const acc = o.yt && YT.info().linked;
  if (acc) { const r = await YT.prepare({ title: String(o.title || ""), privacy: String(o.privacy || "") }); ytUrl = r.url; ytLive = { link: r.link, resumed: !!r.resumed, viewers: null, life: "" }; }
  try { await startOut(o); } catch (e) { ytUrl = ""; ytLive = null; if (acc) await YT.abort(); throw e; }
  if (acc) { clearInterval(ytT); const look = () => YT.watch().then(w => { if (w && ytLive) Object.assign(ytLive, w); }).catch(() => {}); setTimeout(look, 8000); ytT = setInterval(look, 20000); }
}
async function endLiveOut() { clearInterval(ytT); await dropDests(); YT.end(); ytUrl = ""; ytLive = null; }
const target = n => { if (n === "yt" && ytUrl) return ytUrl; const k = getKey(n); return n === "x" || /^rtmps?:/i.test(k) ? k : BASE[n] + k; };

/* ---------- محرك البث ----------
   المسجل (صورة H.264) -> ffmpeg رئيسي (صوت AAC) -> MPEG-TS -> ffmpeg لكل قناة، وواحد للتسجيل.
   كل قناة لوحدها: لو فيسبوك وقع، يوتيوب يكمل، واللي وقع يرجع لوحده. */
const dbg = (t, d) => { if (DEV && process.env.TALKY_TEST) console.error("[" + t + "]", String(d).slice(0, 300)); };
const status = s => { if (director && !director.isDestroyed()) director.webContents.send("status", s); };
const ff = args => spawn(FFMPEG, ["-hide_banner", "-nostdin", ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });

// بيقطّع البث عند كل صورة كاملة (keyframe)، فأي قناة تدخل في النص تبدأ من أول لقطة سليمة
class Gop {
  constructor() { this.rest = Buffer.alloc(0); this.buf = []; this.pat = null; this.seg = []; this.ring = []; }
  push(b) {
    b = this.rest.length ? Buffer.concat([this.rest, b]) : b;
    const n = b.length - (b.length % 188); this.rest = b.subarray(n); b = b.subarray(0, n);
    let from = 0, cut = 0;
    for (let i = 0; i < n; i += 188) {
      const pid = ((b[i + 1] & 31) << 8) | b[i + 2];
      if (pid === 0) this.pat = { b, i };
      else if (pid === 256 && b[i + 1] & 64 && b[i + 3] & 32 && b[i + 4] > 0 && b[i + 5] & 64) { // بداية صورة كاملة
        const p = this.pat; this.buf = []; from = p && p.b === b ? p.i : i;
        if (p && p.b !== b) this.buf.push(p.b.subarray(p.i));
        this.seg.push(b.subarray(cut, from)); this.ring.push({ at: Date.now(), d: this.seg }); this.seg = []; cut = from; // آخر دقيقة محفوظة للإعادة
        while (this.ring.length && Date.now() - this.ring[0].at > 62000) this.ring.shift();
      }
    }
    if (n) { this.buf.push(from ? b.subarray(from) : b); this.seg.push(cut ? b.subarray(cut) : b); }
    return b;
  }
  last(sec) { const t = Date.now() - sec * 1000 - 2500, g = this.ring.filter((x, i) => i > 0 && x.at > t); return g.length ? Buffer.concat(g.flatMap(x => x.d)) : null; }
  get start() { return this.buf.length && this.buf[0][1] !== undefined ? Buffer.concat(this.buf) : null; }
}

class Dest {
  constructor(name, gop) { this.name = name; this.gop = gop; this.fast = 0; this.dead = false; this.connect(); }
  connect() {
    this.state = "connecting"; this.kbps = 0; this.t0 = Date.now(); this.live = false; this.note = "";
    const p = this.p = ff(["-loglevel", "error", "-stats", "-stats_period", "1", "-fflags", "+genpts+nobuffer", "-probesize", "2000000", "-analyzeduration", "3000000", "-f", "mpegts", "-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-bsf:a", "aac_adtstoasc", "-f", "flv", "-flvflags", "no_duration_filesize", target(this.name)]);
    p.stdin.on("error", () => {});
    const g = this.gop.start; if (g) p.stdin.write(g);
    p.stderr.on("data", d => { dbg(this.name, d); // النص الأصلي فيه المفتاح، فمابيتبعتش ولا يتسجل
      const s = String(d), m = s.match(/size=\s*(\d+)\w*\s+time=[\d:.]+\s+bitrate=\s*([\d.]+)kbits/g), last = m && m[m.length - 1].match(/size=\s*(\d+).*bitrate=\s*([\d.]+)/);
      if (last && +last[1] > 0) { this.live = true; this.state = "live"; this.kbps = Math.round(+last[2]); this.fast = 0; this.note = ""; }
      if (/403|Unauthorized|NetStream\.Publish\.(BadName|Denied|Rejected)|Operation not permitted|Input\/output error|End of file|Broken pipe/i.test(s) && !this.live) this.note = "القناة رفضت الاتصال. راجع المفتاح.";
      if (/resolve|Network is unreachable|timed out|Connection refused|-138|-113/i.test(s)) this.note = "مفيش وصول للسيرفر. راجع النت.";
    });
    p.on("error", () => { this.note = "محرك البث مش شغال."; });
    p.on("close", () => {
      if (this.dead || this.p !== p) return;
      if (!this.live && Date.now() - this.t0 < 15000) this.fast++;
      this.state = this.fast >= 4 ? "error" : "retry"; this.kbps = 0;
      setTimeout(() => { if (!this.dead) this.connect(); }, Math.min(15000, 2000 * (this.fast + 1)));
    });
  }
  write(b) {
    const s = this.p.stdin;
    if (this.dead || !s.writable) return;
    if (s.writableLength > 24e6) { this.note = "سرعة الرفع مش مكفية. قلل الجودة."; this.p.kill("SIGKILL"); return; }
    s.write(b);
  }
  stop() { this.dead = true; const p = this.p; return new Promise(ok => { if (p.exitCode !== null) return ok(); p.on("close", ok); p.stdin.end(); setTimeout(() => { p.kill("SIGKILL"); ok(); }, 5000); }); }
}

/* المحرك بيشتغل مرة واحدة، والقنوات والتسجيل بيدخلوا ويخرجوا منه وهو شغال */
const recDir = () => { const d = path.join(app.getPath("videos"), "AVA Bigol FOR Live"); fs.mkdirSync(d, { recursive: true }); return d; };
const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`; };
const end = p => new Promise(ok => { if (!p || p.exitCode !== null) return ok(); p.on("close", ok); p.stdin.end(); setTimeout(() => { p.kill("SIGKILL"); ok(); }, 6000); });
const tell = ev => { if (program && !program.isDestroyed()) program.webContents.executeJavaScript(`dispatchEvent(new Event("${ev}"))`).catch(() => {}); };
function openRec(o) {
  const file = path.join(recDir(), stamp() + ".mp4"), p = ff(["-loglevel", "error", "-fflags", "+genpts", "-f", "mpegts", "-i", "pipe:0", "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", file]);
  const g = o.gop.start; if (g) p.stdin.write(g);
  p.stdin.on("error", () => {}); p.stderr.on("data", d => dbg("rec", d));
  const rec = o.rec = { p, file, since: Date.now(), bad: false }; p.on("close", () => { rec.bad = true; }); p.on("error", () => { rec.bad = true; });
}
async function closeRec(o) { const r = o.rec; if (!r) return ""; o.rec = null; await end(r.p); return r.file; }
async function startCore(quality) {
  if (!program) throw new Error("شاشة البث لسه بتفتح. استنى ثواني.");
  const q = { "1080": [1920, 1080, 6500], "1080h": [1920, 1080, 9000], "720": [1280, 720, 4000] }[quality] || [1280, 720, 4000];
  const o = out = { quality, dests: [], rec: null, main: null, gop: new Gop(), since: 0, blocker: powerSaveBlocker.start("prevent-display-sleep") };
  try {
    const mime = await program.webContents.executeJavaScript(`startOutput(${JSON.stringify({ w: q[0], h: q[1], fps: 30, kbps: q[2] })})`, true);
    if (out !== o) return;
    const copy = /avc1|h264/i.test(mime);
    const v = copy ? ["-c:v", "copy", "-bsf:v", "h264_mp4toannexb,dump_extra=freq=keyframe"] : ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-r", "30", "-g", "60", "-b:v", q[2] + "k", "-maxrate", q[2] + "k", "-bufsize", q[2] * 2 + "k", "-pix_fmt", "yuv420p"];
    const p = o.main = ff(["-loglevel", "error", "-fflags", "+genpts+nobuffer", "-f", "matroska", "-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0", ...v, "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2", "-af", "aresample=async=1000", "-f", "mpegts", "-mpegts_flags", "+pat_pmt_at_frames", "-flush_packets", "1", "pipe:1"]);
    p.stdin.on("error", () => {}); p.stderr.on("data", d => dbg("main", d));
    p.stdout.on("data", raw => { const b = o.gop.push(raw); if (!b.length) return; for (const d of o.dests) d.write(b); if (o.rec && o.rec.p.stdin.writable) o.rec.p.stdin.write(b); });
    p.on("close", () => { if (out === o && !o.stopping) { status({ error: "محرك البث وقف. بيرجع لوحده…" }); revive(); } });
    await program.webContents.executeJavaScript("goOutput()", true);
    o.timer = setInterval(report, 1000);
  } catch (e) { dbg("core", e.stack); await stopOut(); throw new Error(/^[\u0600-\u06ff]/.test(e.message) ? e.message : "المحرك مابدأش. اقفل البرنامج وافتحه تاني."); }
}
async function startOut(opts) {
  const names = ["yt", "fb", "x"].filter(n => opts[n]);
  for (const n of names) if (!getKey(n) && !(n === "yt" && ytUrl)) throw new Error({ yt: "مفتاح يوتيوب ناقص.", fb: "مفتاح فيسبوك ناقص.", x: "لينك السيرفر التالت ناقص." }[n]);
  if (!names.length && !opts.record) throw new Error("اختار قناة واحدة على الأقل، أو التسجيل.");
  if (!out) await startCore(String(opts.quality || "1080"));
  const o = out; if (!o) return;
  if (opts.record && !o.rec) { openRec(o); o.recAuto = names.length > 0; }
  if (names.length && !o.dests.length) { o.since = Date.now(); o.dests = names.map(n => new Dest(n, o.gop)); tell("obsStreamingStarted"); }
  report();
}
const wants = o => ({ quality: o.quality, record: !!o.rec, ...Object.fromEntries(o.dests.map(d => [d.name, true])) });
async function revive(wait = 1500) { const o = out; if (!o) return; const w = wants(o); await stopOut(); if (w.record || w.yt || w.fb || w.x) setTimeout(() => startOut(w).catch(e => status({ error: e.message })), wait); }
async function dropDests() { // البث يقف والتسجيل يكمل لو كان شغال لوحده
  const o = out; if (!o) return;
  const d = o.dests; o.dests = []; o.since = 0; if (d.length) tell("obsStreamingStopped");
  await Promise.all(d.map(x => x.stop()));
  if (o.rec && !o.recAuto) return report();
  await stopOut();
}
async function record(on) {
  if (on) { if (out && out.rec) return; return startOut({ record: true, quality: record.q }); }
  const o = out; if (!o || !o.rec) return;
  if (!o.dests.length) return stopOut();
  const file = await closeRec(o); report(); status({ saved: file });
}
async function replay(sec) {
  const o = out; if (!o) throw new Error("الإعادة بتشتغل وإنت بتبث أو بتسجل.");
  const ts = o.gop.last(Math.max(5, Math.min(60, sec))); if (!ts) throw new Error("استنى ثواني لحد ما يبقى فيه لقطة.");
  const file = path.join(recDir(), "إعادة " + stamp() + ".mp4"), p = ff(["-loglevel", "error", "-fflags", "+genpts", "-f", "mpegts", "-i", "pipe:0", "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart", file]);
  p.stdin.on("error", () => {}); p.stdin.write(ts); await end(p);
  return { name: path.basename(file), data: fs.readFileSync(file) };
}
function report() {
  const o = out; if (!o) return;
  status({ on: o.dests.length > 0, since: o.since, rec: o.rec ? (o.rec.bad ? "error" : "on") : "off", recSince: o.rec ? o.rec.since : 0, dests: Object.fromEntries(o.dests.map(d => [d.name, { state: d.state, kbps: d.kbps, note: d.note }])), youtube: ytLive });
}
async function stopOut() {
  const o = out;
  if (!o || o.stopping) return;
  o.stopping = true; clearInterval(o.timer); if (o.dests.length) tell("obsStreamingStopped");
  if (program && !program.isDestroyed()) { try { await Promise.race([program.webContents.executeJavaScript("stopOutput()", true), new Promise(r => setTimeout(r, 3000))]); } catch { /* الشاشة وقعت */ } }
  await end(o.main); const [file] = await Promise.all([closeRec(o), ...o.dests.map(d => d.stop())]);
  powerSaveBlocker.stop(o.blocker);
  if (out === o) out = null;
  status({ on: false, rec: "off", saved: file });
}
/* عداد الأداء: زي Stats في OBS */
let cpuWas = null;
setInterval(async () => {
  if (!director || director.isDestroyed()) return;
  const cpu = Math.min(100, Math.round(app.getAppMetrics().reduce((a, m) => a + m.cpu.percentCPUUsage, 0) / (cpuWas = cpuWas || require("os").cpus().length)));
  let free = null; try { const f = await fs.promises.statfs(app.getPath("videos")); free = Math.round(f.bavail * f.bsize / 1e9); } catch { /* مش مهم */ }
  if (director && !director.isDestroyed()) director.webContents.send("stats", { cpu, free });
}, 2500);

/* ---------- القناة بين الشاشات والمحرك ---------- */
const safe = (guard, fn) => async (e, ...a) => { if (!guard(e)) throw new Error("denied"); try { return { ok: await fn(...a) }; } catch (x) { return { err: x.message }; } };
function wire() {
  ipcMain.handle("program", safe(fromDirector, (h, q) => { small = q === "720"; return openProgram(/^#obs=[A-Z0-9]{8}&cam=main(&t=[\w-]+)?$/.test(h) ? h : ""); }));
  ipcMain.handle("keys", safe(fromDirector, () => ({ yt: !!getKey("yt") || YT.info().linked, fb: !!getKey("fb"), x: !!getKey("x"), key: !!getKey("yt"), acc: YT.info() })));
  ipcMain.handle("set-key", safe(fromDirector, (n, v) => setKey(n, v)));
  ipcMain.handle("start", safe(fromDirector, o => goLiveOut({ title: o.title, privacy: o.privacy, yt: !!o.yt, fb: !!o.fb, x: !!o.x, record: !!o.record, quality: String(o.quality) })));
  ipcMain.handle("multi-full", safe(fromDirector, () => { if (multi) multi.setFullScreen(!multi.isFullScreen()); }));
  ipcMain.handle("displays", safe(fromDirector, displays));
  ipcMain.handle("project", safe(fromDirector, id => project(String(id))));
  ipcMain.handle("stop", safe(fromDirector, () => endLiveOut()));
  ipcMain.handle("record", safe(fromDirector, (on, q) => { record.q = String(q); return record(!!on); }));
  ipcMain.handle("replay", safe(fromDirector, n => replay(+n || 30)));
  ipcMain.handle("yt-file", safe(fromDirector, t => { YT.setClient(String(t).slice(0, 20000)); }));
  ipcMain.handle("yt-link", safe(fromDirector, async () => { const r = await YT.link(); if (director) { if (director.isMinimized()) director.restore(); director.focus(); } return r; }));
  ipcMain.handle("yt-cancel", safe(fromDirector, () => YT.cancel()));
  ipcMain.handle("yt-unlink", safe(fromDirector, () => { if (out && out.dests.length) throw new Error("وقّف البث الأول."); return YT.unlink(); }));
  ipcMain.handle("web", safe(fromDirector, u => openWeb(String(u).trim())));
  ipcMain.handle("web-close", safe(fromDirector, () => { if (web) web.destroy(); }));
  ipcMain.handle("pick", safe(fromDirector, (kind, id) => { pick = { kind: String(kind), id: String(id || "") }; }));
  ipcMain.handle("folder", safe(fromDirector, () => shell.openPath(recDir())));
  ipcMain.handle("listen", safe(fromDirector, on => { if (program) return program.webContents.executeJavaScript(`listenOutput(${!!on})`, true); }));
  ipcMain.handle("screens", safe(fromDirector, async () => (await desktopCapturer.getSources({ types: ["window", "screen"], thumbnailSize: { width: 320, height: 180 } })).filter(s => s.name && !/^AVA Bigol FOR Live$/.test(s.name)).map(s => ({ id: s.id, name: s.name.slice(0, 60), img: s.thumbnail.toDataURL() }))));
  ipcMain.on("chunk", (e, b) => { if (fromProgram(e) && out && out.main && out.main.stdin.writable) out.main.stdin.write(Buffer.from(b)); });
}

app.whenReady().then(() => {
  if (DEV && process.env.TALKY_TEST) safeStorage.setUsePlainTextEncryption(true); // تجربة على لينكس بس
  Menu.setApplicationMenu(null);
  protocol.handle("app", serve);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(isOurs(wc) && ["media", "display-capture", "fullscreen", "clipboard-sanitized-write"].includes(perm)));
  ses.setPermissionCheckHandler((wc, perm, origin) => (origin || "").startsWith(ORIGIN));
  session.fromPartition("persist:web").setPermissionRequestHandler((wc, perm, cb) => cb(perm === "fullscreen"));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      const wc = req.frame && [program, director, viewer].find(w => w && !w.isDestroyed() && w.webContents.mainFrame.frameToken === req.frame.frameToken);
      if (wc && (wc === program || wc === viewer) && program) return cb({ video: program.webContents.mainFrame });
      if (wc !== director) return cb({});
      const p = pick; pick = null;
      if (!p) return cb({});
      if (p.kind === "pgm" && program) return cb({ video: program.webContents.mainFrame });
      if (p.kind === "web" && web) return cb({ video: web.webContents.mainFrame, audio: web.webContents.mainFrame });
      const s = (await desktopCapturer.getSources({ types: ["window", "screen"], thumbnailSize: { width: 0, height: 0 } })).find(x => x.id === p.id);
      cb(s ? { video: s, ...(process.platform === "win32" ? { audio: "loopback" } : {}) } : {});
    } catch { cb({}); }
  });
  wire(); createDirector();
  for (const n of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(n, () => { if (director) director.webContents.send("displays"); });
});
setInterval(() => { if (app.isReady()) session.defaultSession.flushStorageData(); }, 3000); // آخر تعديل مايضيعش لو الكهربا قطعت
app.on("window-all-closed", () => app.quit());
