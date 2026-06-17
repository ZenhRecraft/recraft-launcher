"use strict";

const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs");

const paths = require("./src/backend/paths");
const settingsStore = require("./src/backend/settings");
const configStore = require("./src/backend/config");
const auth = require("./src/backend/auth");
const { launchGame } = require("./src/backend/launch");
const packManager = require("./src/backend/packManager");

let mainWindow = null;
// Token Minecraft courant (gardé côté main, jamais exposé au renderer).
let currentToken = null;

// Évite qu'une rejection imprévue ne fasse planter silencieusement le process.
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});

function createWindow() {
  paths.ensureDirs();

  const iconPath = path.join(paths.themeDir, "assets", "icon.ico");

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 680,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: "#100a18",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "src", "renderer", "index.html"));
  mainWindow.on("closed", () => (mainWindow = null));
}

let minimizeTimer = null;

function send(type, payload) {
  // Si le jeu se ferme/échoue, on annule la minimisation programmée (ne pas
  // cacher le launcher alors qu'un échec vient de survenir).
  if (type === "error" || type === "close") {
    if (minimizeTimer) {
      clearTimeout(minimizeTimer);
      minimizeTimer = null;
    }
    if (type === "error") console.error("[launch]", payload);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("launch-event", { type, payload });
  }
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

/* ----------------------------- Fenêtre ----------------------------- */
ipcMain.handle("win:minimize", () => mainWindow && mainWindow.minimize());
ipcMain.handle("win:close", () => mainWindow && mainWindow.close());

/* --------------------------- Config / thème ------------------------ */

// Résout le dossier de jeu effectif (réglage utilisateur ou défaut).
function resolveGameDir() {
  const s = settingsStore.load();
  return s.gameDir && s.gameDir.trim() ? s.gameDir : paths.defaultGameDir;
}

// Config exposée au renderer : on retire les champs sensibles (endpoint distant).
function rendererConfig(config) {
  const { remote, auth, ...safe } = config;
  return safe;
}

function readThemeCss() {
  try {
    return fs.readFileSync(paths.themeCss, "utf-8");
  } catch {
    return "";
  }
}

ipcMain.handle("config:get", async () => {
  const config = configStore.load();
  return {
    config: rendererConfig(config),
    themeCss: readThemeCss(),
    themeDir: paths.themeDir,
    modCount: packManager.countMods(resolveGameDir()),
    packVersion: await packManager.readManifestVersion(),
  };
});

// Recharge le thème ET le branding (config/launcher.json) à chaud.
ipcMain.handle("theme:reload", () => {
  return {
    config: rendererConfig(configStore.load()),
    themeCss: readThemeCss(),
  };
});

/* --------------------- Compteur joueurs en ligne ------------------- */
function getByPath(obj, dotted) {
  if (!dotted) return obj;
  return dotted.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

ipcMain.handle("counter:get", async () => {
  const cfg = configStore.load().counter || {};
  if (!cfg.enabled || !cfg.url) return null;
  try {
    const res = await fetch(cfg.url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = getByPath(data, cfg.jsonPath);
    const count = Number(raw);
    return Number.isFinite(count) ? { count } : null;
  } catch {
    return null;
  }
});

/* ----------------------------- Réglages ---------------------------- */
ipcMain.handle("settings:get", () => settingsStore.load());
ipcMain.handle("settings:save", (_e, patch) => settingsStore.save(patch));
ipcMain.handle("settings:reset", () => settingsStore.reset());

ipcMain.handle("dialog:pickDir", async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("dialog:pickFile", async (_e, filters) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: filters || [],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("shell:openExternal", (_e, url) => shell.openExternal(url));
ipcMain.handle("shell:openPath", (_e, p) => shell.openPath(p));

/* ------------------------ Authentification ------------------------- */
ipcMain.handle("auth:silent", async () => {
  const res = await auth.silent();
  if (res) currentToken = res.token;
  return res ? res.profile : null;
});

ipcMain.handle("auth:login", async () => {
  const res = await auth.login((info) => {
    // Ouvre microsoft.com/link et transmet le code à afficher au joueur.
    if (info && info.url) shell.openExternal(info.url);
    send("device-code", info);
  });
  currentToken = res.token;
  return res.profile;
});

ipcMain.handle("auth:logout", () => {
  auth.logout();
  currentToken = null;
  return true;
});

/* ------------------------------ Jeu -------------------------------- */
ipcMain.handle("game:launch", async (_e, options = {}) => {
  if (!currentToken) throw new Error("Vous devez être connecté pour jouer.");
  const config = configStore.load();
  try {
    await launchGame(currentToken, config, ({ type, payload }) => send(type, payload), options);
    if (!settingsStore.load().keepLauncherOpen) {
      // Laisse le temps au jeu de démarrer avant de réduire le launcher.
      // Annulé automatiquement (cf. send) si un 'error'/'close' survient avant.
      minimizeTimer = setTimeout(() => {
        minimizeTimer = null;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
      }, 4000);
    }
    return { ok: true };
  } catch (e) {
    send("error", e.message || String(e));
    throw e;
  }
});
