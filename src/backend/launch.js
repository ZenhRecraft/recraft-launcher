"use strict";

const fs = require("fs");
const path = require("path");
const { Client } = require("minecraft-launcher-core");
const settingsStore = require("./settings");
const packManager = require("./packManager");
const remotePack = require("./remotePack");
const endpoint = require("./endpoint");
const paths = require("./paths");

/**
 * Sous Windows, lance le jeu avec javaw.exe (Java "fenêtré", SANS console noire)
 * plutôt que java.exe (qui ouvre une fenêtre d'invite de commandes).
 * @returns {string|undefined} chemin/commande Java à passer à MCLC
 */
function resolveJavaExecutable(userJavaPath) {
  const set = (userJavaPath || "").trim();

  if (process.platform !== "win32") {
    return set || undefined; // Linux/macOS : pas de console parasite
  }

  // 1) Chemin renseigné par l'utilisateur -> convertir vers javaw.exe.
  if (set) {
    try {
      if (fs.statSync(set).isDirectory()) {
        for (const c of [path.join(set, "bin", "javaw.exe"), path.join(set, "javaw.exe")]) {
          if (fs.existsSync(c)) return c;
        }
      }
    } catch {}
    if (/java\.exe$/i.test(set)) {
      const w = set.replace(/java\.exe$/i, "javaw.exe");
      if (fs.existsSync(w)) return w;
    }
    return set; // déjà javaw, ou commande nue
  }

  // 2) Sinon, via JAVA_HOME si disponible.
  if (process.env.JAVA_HOME) {
    const c = path.join(process.env.JAVA_HOME, "bin", "javaw.exe");
    if (fs.existsSync(c)) return c;
  }

  // 3) Repli : "javaw" depuis le PATH (présent à côté de java.exe).
  return "javaw";
}

/**
 * Lancement de Minecraft Forge 1.20.1 via minecraft-launcher-core.
 *
 * @param {object} token    token Minecraft msmc (expose .mclc())
 * @param {object} config   config/launcher.json chargée
 * @param {(e:{type:string,payload:any})=>void} emit  callback d'événements UI
 * @param {object} [options] { directConnect:boolean }
 */
async function launchGame(token, config, emit, options = {}) {
  const settings = settingsStore.load();
  const gameDir =
    settings.gameDir && settings.gameDir.trim() ? settings.gameDir : paths.defaultGameDir;

  // 1) Synchronise le modpack. Distant prioritaire ; local en secours.
  const remoteCfg = config.remote || {};
  const remoteUrl =
    remoteCfg.url && remoteCfg.url.trim() ? remoteCfg.url.trim() : endpoint.remoteUrl();

  let synced = false;
  if (remoteCfg.enabled && remoteUrl) {
    const r = await remotePack.sync(gameDir, { url: remoteUrl }, emit);
    if (r.ok) {
      synced = true;
      emit({
        type: "log",
        payload: `Modpack v${r.packVersion} — ${r.downloaded} téléchargé(s), ${r.removed} supprimé(s)`,
      });
    } else {
      emit({ type: "log", payload: `Serveur de modpack injoignable (${r.reason}).` });
    }
  }

  if (!synced) {
    emit({ type: "status", payload: "Préparation du modpack local…" });
    const local = await packManager.sync(gameDir, emit);
    emit({ type: "log", payload: `Modpack local v${local.packVersion}` });
  }

  // 2) Résout l'installateur Forge (instance d'abord, pack embarqué ensuite).
  const mc = config.minecraft || {};
  const forgeInstaller =
    mc.loader === "forge"
      ? packManager.resolveForgeInstaller(mc.forgeInstaller, gameDir)
      : null;

  if (mc.loader === "forge" && !forgeInstaller) {
    throw new Error(
      "Installateur Forge introuvable. Si c'est la première installation, " +
        "vérifie ta connexion : le serveur de modpack doit être joignable pour " +
        "télécharger Forge et les mods. Réessaie."
    );
  }

  // 3) Clamp mémoire : ramMin ne doit jamais dépasser ramMax (sinon la JVM refuse).
  const ramMax = Math.max(512, settings.ramMaxMb | 0);
  const ramMin = Math.min(Math.max(512, settings.ramMinMb | 0), ramMax);

  const jvmArgs = (settings.jvmArgs || "").split(/\s+/).filter(Boolean);

  const opts = {
    authorization: token.mclc(),
    root: gameDir,
    version: { number: mc.version || "1.20.1", type: "release" },
    memory: { max: `${ramMax}M`, min: `${ramMin}M` },
    window: {
      width: settings.width,
      height: settings.height,
      fullscreen: !!settings.fullscreen,
    },
    overrides: { maxSockets: 4 },
  };

  if (forgeInstaller) opts.forge = forgeInstaller;
  // javaw.exe sous Windows -> pas de fenêtre d'invite de commandes au lancement.
  const javaExe = resolveJavaExecutable(settings.javaPath);
  if (javaExe) opts.javaPath = javaExe;
  if (jvmArgs.length) opts.customArgs = jvmArgs;

  // Connexion directe au serveur (Minecraft 1.20+ : --quickPlayMultiplayer).
  const serverAddr =
    config.server && config.server.address ? config.server.address.trim() : "";
  if (options.directConnect && serverAddr) {
    opts.customLaunchArgs = ["--quickPlayMultiplayer", serverAddr];
    emit({ type: "log", payload: `Connexion directe au serveur : ${serverAddr}` });
  }

  // 4) Lance et relaie les événements.
  const launcher = new Client();

  launcher.on("debug", (m) => emit({ type: "log", payload: String(m) }));
  launcher.on("data", (m) => emit({ type: "log", payload: String(m) }));
  launcher.on("progress", (p) => emit({ type: "progress", payload: p }));
  launcher.on("download-status", (p) => emit({ type: "progress", payload: p }));
  launcher.on("arguments", () => emit({ type: "status", payload: "Démarrage du jeu…" }));
  launcher.on("close", (code) => emit({ type: "close", payload: code }));

  emit({ type: "status", payload: "Préparation de Minecraft / Forge…" });

  // MCLC.launch() ne rejette jamais : il renvoie le process enfant, ou null en échec.
  const child = await launcher.launch(opts);
  if (!child) {
    throw new Error(
      "Échec du démarrage du jeu. Vérifie que Java 17+ est installé " +
        "(ou renseigne son chemin dans Paramètres), puis consulte les logs."
    );
  }

  emit({ type: "launched", payload: true });
  return launcher;
}

module.exports = { launchGame };
