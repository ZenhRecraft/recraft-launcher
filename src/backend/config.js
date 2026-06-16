"use strict";

const fs = require("fs");
const paths = require("./paths");

/**
 * Charge la configuration de branding/contenu du launcher
 * (config/launcher.json). Tout le contenu visible et les infos du modpack
 * y sont définis pour rester éditables sans toucher au code.
 */

const FALLBACK = {
  appName: "Recraft Launcher",
  serverName: "Recraft",
  minecraft: {
    version: "1.20.1",
    loader: "forge",
    forgeVersion: "47.3.0",
    forgeInstaller: "forge/forge-1.20.1-47.3.0-installer.jar",
  },
  theme: { colors: {}, background: "assets/background.png", logo: "assets/logo.png" },
  content: { slogan: "", news: [], links: [] },
  server: { address: "" },
  // Mise à jour distante du modpack (auto-update). Désactivé par défaut.
  remote: { enabled: false, url: "" },
  // Compteur de joueurs en ligne (via API JSON, pas de ping serveur).
  counter: { enabled: false, url: "", jsonPath: "online", refreshSeconds: 60 },
  // Auth Microsoft : client_id d'une app Azure (avec redirect http://localhost)
  // pour la connexion dans le navigateur. Vide = ancienne fenêtre intégrée.
  auth: { clientId: "" },
};

function load() {
  try {
    const raw = fs.readFileSync(paths.launcherConfig, "utf-8");
    return { ...FALLBACK, ...JSON.parse(raw) };
  } catch (e) {
    return { ...FALLBACK };
  }
}

module.exports = { load, FALLBACK };
