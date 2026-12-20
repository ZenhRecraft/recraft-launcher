"use strict";

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");

const paths = require("./src/backend/paths");
const settingsStore = require("./src/backend/settings");
const configStore = require("./src/backend/config");
const auth = require("./src/backend/auth");
const { launchGame, repairInstall } = require("./src/backend/launch");
const seasons = require("./src/backend/seasons");
const packManager = require("./src/backend/packManager");
const serverStatus = require("./src/backend/serverStatus");
const newsStore = require("./src/backend/news");
const stats = require("./src/backend/stats");
const userMods = require("./src/backend/userMods");
const endpoint = require("./src/backend/endpoint");
const remoteConfig = require("./src/backend/remoteConfig");
const remotePack = require("./src/backend/remotePack");
const telemetry = require("./src/backend/telemetry");
const logUpload = require("./src/backend/logUpload");
const { LauncherError, classify, describe } = require("./src/backend/errors");

let mainWindow = null;
// Token + profil Minecraft courants (gardés côté main, jamais exposés au renderer).
let currentToken = null;
let currentProfile = null;

// Verrou d'instance unique : empêche d'ouvrir deux launchers à la fois.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// État de lancement du jeu : interdit de lancer deux fois le modpack.
let gameRunning = false;
let sessionStart = 0;
// Season of the running game, for the per season play time.
let sessionSeason = "";
// Dernier état connu de la mise à jour (rejoué quand le renderer est prêt).
let lastUpdateState = null;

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
    backgroundColor: "#201b26",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "src", "renderer", "index.html"));
  mainWindow.on("closed", () => (mainWindow = null));

  // Durcissement : l'UI est 100 % locale. On refuse toute navigation vers une
  // page distante (qui hériterait sinon de window.api) et on ouvre les liens
  // http(s) dans le navigateur système plutôt que dans la fenêtre.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try { const u = new URL(url); if (u.protocol === "http:" || u.protocol === "https:") shell.openExternal(url); } catch {}
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://")) e.preventDefault();
  });

  // Une fois l'UI chargée : rejoue le dernier état de MAJ + lance la vérification.
  mainWindow.webContents.on("did-finish-load", () => {
    if (lastUpdateState) send("update", lastUpdateState);
  });
}

/* ------------------------- Mise à jour automatique ----------------------- */
// Bootstrap: the renderer calls update:bootstrap while the splash screen is
// shown. If a newer version exists it is downloaded and installed silently,
// then the launcher restarts on the new version before the home screen opens.
// No update, no network or any error: the launcher starts normally.
const UPDATE_CHECK_TIMEOUT_MS = 10000;
let autoUpdater = null;

function loadUpdater() {
  if (autoUpdater || !app.isPackaged) return autoUpdater;
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch {
    return null; // dépendance absente -> pas de MAJ auto
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  const setState = (state) => { lastUpdateState = state; send("update", state); };
  autoUpdater.on("update-available", (info) =>
    setState({ state: "available", version: info && info.version }));
  autoUpdater.on("download-progress", (p) =>
    send("update", { state: "downloading", percent: Math.round(p.percent || 0) }));
  autoUpdater.on("update-downloaded", (info) => {
    setState({ state: "installing", version: info && info.version });
    // Silent install, then relaunch on the new version.
    setTimeout(() => {
      try { autoUpdater.quitAndInstall(true, true); } catch (e) { console.error("[update]", e); }
    }, 800);
  });
  autoUpdater.on("error", (e) =>
    send("update", { state: "error", message: String(e && e.message ? e.message : e) }));
  return autoUpdater;
}

ipcMain.handle("update:install", () => {
  try { if (autoUpdater) autoUpdater.quitAndInstall(true, true); } catch (e) { return String(e); }
  return true;
});

// Resolves { updating: true } when an update is being downloaded (the app
// will restart by itself), { updating: false } otherwise.
ipcMain.handle("update:bootstrap", () => {
  const updater = loadUpdater();
  if (!updater) return { updating: false };
  return new Promise((resolve) => {
    let done = false;
    const finish = (updating) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      updater.removeListener("update-available", onAvailable);
      updater.removeListener("update-not-available", onNone);
      updater.removeListener("error", onNone);
      resolve({ updating });
    };
    const onAvailable = () => finish(true);
    const onNone = () => finish(false);
    const timer = setTimeout(onNone, UPDATE_CHECK_TIMEOUT_MS);
    updater.once("update-available", onAvailable);
    updater.once("update-not-available", onNone);
    updater.once("error", onNone);
    updater.checkForUpdates().catch(onNone);
  });
});

// URL de base du serveur de pack (obfusquée), pour les actus distantes.
function remoteBaseUrl() {
  const cfg = configStore.load().remote || {};
  if (!cfg.enabled) return "";
  return cfg.url && cfg.url.trim() ? cfg.url.trim() : endpoint.remoteUrl();
}

let minimizeTimer = null;

// A game that exits with an error within this delay counts as a crash.
const CRASH_WINDOW_MS = 10 * 60 * 1000;

/** Player facing error object (code, title, cause, action, help) from any error. */
function errorInfo(e, fallback) {
  if (e instanceof LauncherError) return describe(e.code, e.detail);
  return describe(classify(e, fallback), (e && e.message) || String(e));
}

function send(type, payload) {
  if (type === "log" || type === "status") logUpload.record(payload);
  else if (type === "error") logUpload.record("ERREUR " + (payload && payload.code ? `[${payload.code}] ${payload.detail || payload.title}` : payload));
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

// Remote launcher config: fetched once at start (5 s max), awaited by the
// handlers that need it. Telemetry starts once it is known.
let remoteReady = Promise.resolve();
app.whenReady().then(() => {
  remoteReady = remoteConfig.refresh(remoteBaseUrl()).catch(() => {});
  telemetry.init({
    version: app.getVersion(),
    pack: activeSeasonNumber(),
    enabled: () => settingsStore.load().telemetry !== false,
  });
  // The remote default season is only known once the remote config is in.
  remoteReady.then(() => {
    telemetry.init({ pack: activeSeasonNumber() });
    telemetry.track("app_start");
  });
  createWindow();
});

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

/** Active season catalog entry (null without a season catalog). */
function activeSeason() {
  return seasons.active(configStore.load(), settingsStore.load());
}

/** Number of the active season, else the season shown as current. */
function activeSeasonNumber() {
  try {
    const e = activeSeason();
    if (e) return e.n;
    return (configStore.load().seasons || {}).current || "";
  } catch {
    return "";
  }
}

// Game folder of the active season (each season has its own folder).
function resolveGameDir() {
  return seasons.gameDirOf(activeSeason(), settingsStore.load());
}

// Personal mods folder of the active season.
function resolveUserModsDir() {
  return seasons.userModsDirOf(activeSeason());
}

// Config exposée au renderer : on retire les champs sensibles (endpoint distant).
// The minecraft block, slogan, multiplayer list and join host are the active
// season's. `activeSeason` tells the renderer which pack is installed.
function rendererConfig(rawConfig) {
  const { config, entry } = seasons.effectiveConfig(rawConfig, settingsStore.load());
  const { remote, auth, seasonPacks, ...safe } = config;
  safe.servers = seasons.serverListsOf(entry).open;
  safe.joinHost = seasons.joinHostOf(entry);
  safe.activeSeason = entry
    ? { id: entry.id, n: entry.n, name: entry.name || "", loader: seasons.loaderLabel(entry.minecraft) }
    : null;
  return safe;
}

/** Seasons the player can pick, newest first, with their install state. */
async function seasonChoices() {
  const config = configStore.load();
  const settings = settingsStore.load();
  const list = seasons.catalog(config);
  const active = seasons.active(config, settings);
  const def = seasons.defaultId(config, list);
  const out = [];
  for (const e of list) {
    let installed = null;
    try {
      const m = await remotePack.readMarker(seasons.gameDirOf(e, settings));
      installed = (m && m.packVersion) || null;
    } catch {}
    out.push({
      id: e.id,
      n: e.n,
      name: e.name || "",
      style: e.style || "",
      mc: e.minecraft.version,
      loader: seasons.loaderLabel(e.minecraft),
      installed,
      active: !!active && active.id === e.id,
      isDefault: e.id === def,
    });
  }
  return out;
}

/** Version of the installed pack (remote marker), else the embedded one. */
async function installedPackVersion() {
  try {
    const m = await remotePack.readMarker(resolveGameDir());
    if (m && m.packVersion) return m.packVersion;
  } catch {}
  // A season pack not installed yet has no version (the embedded manifest is
  // the historic single pack).
  if (activeSeason()) return null;
  return packManager.readManifestVersion();
}

function readThemeCss() {
  try {
    return fs.readFileSync(paths.themeCss, "utf-8");
  } catch {
    return "";
  }
}

async function configPayload() {
  const config = configStore.load();
  return {
    config: rendererConfig(config),
    themeCss: readThemeCss(),
    themeDir: paths.themeDir,
    modCount: packManager.countMods(resolveGameDir()),
    packVersion: await installedPackVersion(),
    optimizedJvmArgs: settingsStore.OPTIMIZED_JVM_ARGS,
  };
}

ipcMain.handle("config:get", async () => {
  await remoteReady;
  return configPayload();
});

/* ------------------------------ Seasons ------------------------------ */
ipcMain.handle("seasons:list", async () => {
  await remoteReady;
  return seasonChoices();
});

// Picks the season pack to play. Refused while the game runs or installs.
// Returns {ok:true, payload, seasons} with the new renderer config.
ipcMain.handle("season:select", async (_e, id) => {
  await remoteReady;
  if (gameRunning) return { ok: false, busy: true };
  const list = seasons.catalog(configStore.load());
  if (typeof id !== "string" || !list.some((e) => e.id === id)) return { ok: false };
  settingsStore.save({ season: id });
  telemetry.init({ pack: activeSeasonNumber() });
  return { ok: true, payload: await configPayload(), seasons: await seasonChoices() };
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

// Statut des serveurs Minecraft (joueurs en ligne) via Server List Ping.
// Renvoie le total (somme) + le détail par serveur, pour l'affichage + le survol.
ipcMain.handle("server:status", async () => {
  const config = seasons.effectiveConfig(configStore.load(), settingsStore.load()).config;
  // Compteur : on pingue statusServers (s1/s2) si défini, sinon la liste des serveurs.
  const servers = (Array.isArray(config.statusServers) && config.statusServers.length)
    ? config.statusServers.filter((s) => s && s.address)
    : configStore.serversOf(config);
  if (!servers.length) return null;

  const results = await Promise.all(
    servers.map(async (s) => {
      const st = await serverStatus.status(s.address).catch(() => null);
      return {
        name: s.name,
        address: s.address,
        online: st ? st.online : null,
        max: st ? st.max : null,
        reachable: !!st,
      };
    })
  );

  const reachable = results.filter((r) => r.reachable);
  const total = reachable.length
    ? {
        online: reachable.reduce((a, r) => a + (r.online || 0), 0),
        max: reachable.reduce((a, r) => a + (r.max || 0), 0),
      }
    : null;
  return { servers: results, total };
});

/* ----------------------------- Actualités -------------------------------- */
ipcMain.handle("news:get", async () => {
  const config = configStore.load();
  const legacy = (config.content || {}).news || [];
  try {
    return await newsStore.getNews(remoteBaseUrl(), legacy);
  } catch {
    return legacy;
  }
});

/* ------------------------------- Stats ----------------------------------- */
ipcMain.handle("stats:get", () => {
  if (!currentProfile) return null;
  const s = stats.get(currentProfile.uuid) || {};
  return { ...s, name: currentProfile.name, uuid: currentProfile.uuid };
});

/* ------------------------------ Dossiers --------------------------------- */
ipcMain.handle("app:version", () => app.getVersion());

/* ------------------------------ Support ---------------------------------- */
// Uploads the launcher log and the end of latest.log (secrets and the account
// folder name masked). Never throws: the renderer shows ok/ref or the error.
ipcMain.handle("log:upload", async (_e, code) => {
  await remoteReady;
  return logUpload.upload({
    code: typeof code === "string" ? code : "",
    version: app.getVersion(),
    gameDir: resolveGameDir(),
  });
});
ipcMain.handle("app:openLauncherDir", () => shell.openPath(paths.dataDir));
ipcMain.handle("app:openInstanceDir", () => shell.openPath(resolveGameDir()));

/* --------------------------- Mods perso (usermods) ----------------------- */
ipcMain.handle("usermods:list", () => userMods.list(resolveUserModsDir()));
ipcMain.handle("usermods:add", async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Mods Java", extensions: ["jar"] }],
  });
  const dir = resolveUserModsDir();
  if (!r.canceled) for (const p of r.filePaths) { try { userMods.add(p, dir); } catch {} }
  return userMods.list(dir);
});
ipcMain.handle("usermods:remove", (_e, name) => {
  const dir = resolveUserModsDir();
  userMods.remove(name, dir);
  return userMods.list(dir);
});
ipcMain.handle("usermods:toggle", (_e, payload) => {
  const dir = resolveUserModsDir();
  userMods.setEnabled(payload.name, payload.enabled, dir);
  return userMods.list(dir);
});
ipcMain.handle("usermods:openDir", () => {
  const dir = resolveUserModsDir();
  userMods.ensureDir(dir);
  return shell.openPath(dir);
});

/* ----------------------------- Réglages ---------------------------- */
ipcMain.handle("settings:get", () => settingsStore.load());
ipcMain.handle("settings:save", (_e, patch) => {
  // Valide les champs qui deviennent des cibles d'exécution/écriture : un
  // javaPath non existant ou un gameDir invalide n'est jamais persisté.
  const clean = { ...(patch || {}) };
  if (typeof clean.javaPath === "string" && clean.javaPath.trim()) {
    const jp = clean.javaPath.trim();
    if (!/java(w)?(\.exe)?$/i.test(jp) || !fs.existsSync(jp)) delete clean.javaPath;
  }
  if (typeof clean.gameDir === "string" && clean.gameDir.trim()) {
    try { if (!fs.statSync(clean.gameDir).isDirectory()) delete clean.gameDir; }
    catch { delete clean.gameDir; }
  }
  return settingsStore.save(clean);
});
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

// Ouverture d'URL externe : uniquement http/https/mailto (bloque file:, smb:,
// ms-msdt:, etc. qui pourraient lancer un exécutable local ou un gestionnaire
// d'URI dangereux).
ipcMain.handle("shell:openExternal", (_e, url) => {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "mailto:") return false;
    return shell.openExternal(u.href);
  } catch { return false; }
});
// Ouverture de dossier : restreinte aux répertoires connus du launcher.
ipcMain.handle("shell:openPath", (_e, p) => {
  const allowed = [paths.dataDir, resolveGameDir(), resolveUserModsDir()].map((d) => path.resolve(d));
  const target = path.resolve(String(p || ""));
  if (!allowed.some((d) => target === d || target.startsWith(d + path.sep))) return "chemin non autorisé";
  return shell.openPath(target);
});

/* ------------------------ Authentification ------------------------- */
ipcMain.handle("auth:silent", async () => {
  const res = await auth.silent();
  if (res) {
    currentToken = res.token;
    currentProfile = res.profile;
    telemetry.track("login_ok");
  }
  return res ? res.profile : null;
});

// Returns {ok:true, profile} or {ok:false, error} (error codes survive IPC
// only as plain objects).
ipcMain.handle("auth:login", async () => {
  try {
    const res = await auth.login((info) => {
      // Copies the code, opens microsoft.com/link with it pre-filled, and shows the modal.
      if (info && info.userCode) clipboard.writeText(info.userCode);
      if (info && info.url) shell.openExternal(info.url);
      send("device-code", info);
    });
    currentToken = res.token;
    currentProfile = res.profile;
    telemetry.track("login_ok");
    return { ok: true, profile: res.profile };
  } catch (e) {
    logUpload.record("Connexion échouée : " + ((e && e.message) || e));
    telemetry.track("login_fail", "E-AUTH");
    return { ok: false, error: describe("E-AUTH", (e && e.message) || String(e)) };
  }
});

ipcMain.handle("auth:logout", () => {
  auth.logout();
  currentToken = null;
  currentProfile = null;
  return true;
});

/* ------------------------------ Jeu -------------------------------- */

// Relais d'événements du lancement : suit l'état du jeu + les statistiques.
function gameEmit({ type, payload }) {
  if (type === "track") {
    telemetry.track(payload && payload.e, payload && payload.c);
    return;
  }
  if (type === "launched") {
    sessionStart = Date.now();
    sessionSeason = activeSeasonNumber();
    if (currentProfile) stats.recordLaunch(currentProfile.uuid, currentProfile.name);
  } else if (type === "close") {
    const ranMs = sessionStart ? Date.now() - sessionStart : 0;
    if (currentProfile && sessionStart) {
      stats.recordSession(currentProfile.uuid, ranMs, sessionSeason || undefined);
    }
    sessionStart = 0;
    gameRunning = false;
    send(type, payload);
    const code = typeof payload === "number" ? payload : parseInt(payload, 10);
    if (Number.isFinite(code) && code !== 0 && ranMs < CRASH_WINDOW_MS) {
      telemetry.track("game_crash", "E-LAUNCH");
      send("error", describe("E-LAUNCH", `code de sortie ${code}`));
    } else {
      telemetry.track("game_exit");
    }
    return;
  } else if (type === "error") {
    gameRunning = false;
  }
  send(type, payload);
}

ipcMain.handle("game:launch", async (_e, options = {}) => {
  if (!currentToken) {
    const info = describe("E-AUTH", "aucune session active");
    send("error", info);
    return { ok: false, error: info };
  }
  // Une seule instance du modpack à la fois (les 2 boutons partagent ce verrou).
  if (gameRunning) {
    send("status", "Le jeu est déjà lancé.");
    return { ok: false, alreadyRunning: true };
  }
  gameRunning = true;

  const config = configStore.load();
  try {
    await remoteConfig.refresh(remoteBaseUrl(), true);
    telemetry.track("sync_start");
    await launchGame(currentToken, config, gameEmit, options);
    telemetry.track("launch");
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
    gameRunning = false;
    const info = errorInfo(e, "E-LAUNCH");
    telemetry.track(e && e.preflight ? "preflight_fail" : "sync_fail", info.code);
    send("error", info);
    return { ok: false, error: info };
  }
});

// "Réparer": full hash check of the pack, Forge libraries and Java.
// Returns {ok:true, report} or {ok:false, error}.
ipcMain.handle("game:repair", async () => {
  if (gameRunning) {
    return { ok: false, busy: true };
  }
  gameRunning = true;
  const config = configStore.load();
  const emit = ({ type, payload }) => {
    if (type === "track") return; // repair has its own event
    send(type, payload);
  };
  try {
    await remoteConfig.refresh(remoteBaseUrl(), true);
    const report = await repairInstall(config, emit);
    telemetry.track("repair");
    return { ok: true, report };
  } catch (e) {
    const info = errorInfo(e, "E-LAUNCH");
    telemetry.track("repair", info.code);
    send("error", info);
    return { ok: false, error: info };
  } finally {
    gameRunning = false;
  }
});
