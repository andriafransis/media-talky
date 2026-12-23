"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("studioOut", { chunk: b => ipcRenderer.send("chunk", b) });
