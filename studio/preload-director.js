"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const call = async (ch, ...a) => { const r = await ipcRenderer.invoke(ch, ...a); if (r && r.err) throw new Error(r.err); return r && r.ok; };
contextBridge.exposeInMainWorld("studio", {
  openProgram: h => call("program", h), keys: () => call("keys"), setKey: (n, v) => call("set-key", n, v), start: o => call("start", o), stop: () => call("stop"),
  openWeb: u => call("web", u), closeWeb: () => call("web-close"), pick: (k, id) => call("pick", k, id), screens: () => call("screens"), folder: () => call("folder"), displays: () => call("displays"), project: id => call("project", id), listen: v => call("listen", v),
  onStatus: f => ipcRenderer.on("status", (_, s) => f(s)), onProjector: f => ipcRenderer.on("projector", (_, v) => f(v)), onDisplays: f => ipcRenderer.on("displays", () => f()), onWebClosed: f => ipcRenderer.on("web-closed", () => f())
});
