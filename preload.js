"use strict";

const { contextBridge, ipcRenderer } = require("electron");

/**
 * Pont sécurisé entre le renderer (UI) et le main process.
 * Le renderer n'a aucun accès direct à Node : tout passe par cette API.
 */
contextBridge.exposeInMainWorld("api", {
  // Fenêtre
  minimize: () => ipcRenderer.invoke("win:minimize"),
  close: () => ipcRenderer.invoke("win:close"),

  // Config / thème
  getConfig: () => ipcRenderer.invoke("config:get"),
  reloadTheme: () => ipcRenderer.invoke("theme:reload"),
  getCounter: () => ipcRenderer.invoke("counter:get"),

  // Réglages
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (patch) => ipcRenderer.invoke("settings:save", patch),
  resetSettings: () => ipcRenderer.invoke("settings:reset"),
  pickDir: () => ipcRenderer.invoke("dialog:pickDir"),
  pickFile: (filters) => ipcRenderer.invoke("dialog:pickFile", filters),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  openPath: (p) => ipcRenderer.invoke("shell:openPath", p),

  // Auth
  authSilent: () => ipcRenderer.invoke("auth:silent"),
  authLogin: () => ipcRenderer.invoke("auth:login"),
  authLogout: () => ipcRenderer.invoke("auth:logout"),

  // Jeu
  launch: (options) => ipcRenderer.invoke("game:launch", options || {}),
  onLaunchEvent: (cb) =>
    ipcRenderer.on("launch-event", (_e, data) => cb(data)),
});
