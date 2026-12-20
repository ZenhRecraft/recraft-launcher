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
  getServerStatus: () => ipcRenderer.invoke("server:status"),
  getNews: () => ipcRenderer.invoke("news:get"),
  getStats: () => ipcRenderer.invoke("stats:get"),
  appVersion: () => ipcRenderer.invoke("app:version"),

  // Réglages
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (patch) => ipcRenderer.invoke("settings:save", patch),
  resetSettings: () => ipcRenderer.invoke("settings:reset"),
  pickDir: () => ipcRenderer.invoke("dialog:pickDir"),
  pickFile: (filters) => ipcRenderer.invoke("dialog:pickFile", filters),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  openPath: (p) => ipcRenderer.invoke("shell:openPath", p),
  openLauncherDir: () => ipcRenderer.invoke("app:openLauncherDir"),
  openInstanceDir: () => ipcRenderer.invoke("app:openInstanceDir"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  bootstrapUpdate: () => ipcRenderer.invoke("update:bootstrap"),

  // Mods perso
  listUserMods: () => ipcRenderer.invoke("usermods:list"),
  addUserMods: () => ipcRenderer.invoke("usermods:add"),
  removeUserMod: (name) => ipcRenderer.invoke("usermods:remove", name),
  toggleUserMod: (name, enabled) => ipcRenderer.invoke("usermods:toggle", { name, enabled }),
  openUserModsDir: () => ipcRenderer.invoke("usermods:openDir"),

  // Auth
  authSilent: () => ipcRenderer.invoke("auth:silent"),
  authLogin: () => ipcRenderer.invoke("auth:login"),
  authLogout: () => ipcRenderer.invoke("auth:logout"),

  // Season packs (one folder per season, both stay installed)
  listSeasons: () => ipcRenderer.invoke("seasons:list"),
  selectSeason: (id) => ipcRenderer.invoke("season:select", id),

  // Jeu
  launch: (options) => ipcRenderer.invoke("game:launch", options || {}),
  repair: () => ipcRenderer.invoke("game:repair"),

  // Support
  uploadLog: (code) => ipcRenderer.invoke("log:upload", code || ""),
  onLaunchEvent: (cb) =>
    ipcRenderer.on("launch-event", (_e, data) => cb(data)),
});
