"use strict";

const fs = require("fs");
const { Auth } = require("msmc");
const paths = require("./paths");

/**
 * Authentification Microsoft / Minecraft via msmc.
 *
 * - login()   : ouvre la fenêtre Microsoft, récupère un token Minecraft,
 *               et persiste le refresh token pour les sessions suivantes.
 * - silent()  : tente de reconnecter sans interaction via le refresh token.
 * - logout()  : supprime le compte stocké.
 *
 * Les objets retournés exposent .mclc() pour minecraft-launcher-core.
 */

function saveRefresh(xboxManager) {
  try {
    const refresh = xboxManager.save();
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(paths.accountFile, JSON.stringify({ refresh }), "utf-8");
  } catch (e) {
    // Non bloquant : l'utilisateur devra juste se reconnecter.
    console.warn("[auth] impossible de sauvegarder le compte:", e.message);
  }
}

function loadRefresh() {
  try {
    const raw = fs.readFileSync(paths.accountFile, "utf-8");
    return JSON.parse(raw).refresh;
  } catch {
    return null;
  }
}

function profileFrom(mcToken) {
  const mclc = mcToken.mclc();
  return {
    name: mclc.name,
    uuid: mclc.uuid,
    // Évite d'exposer les tokens au renderer.
  };
}

async function login() {
  const authManager = new Auth("select_account");
  const xboxManager = await authManager.launch("electron");
  const mcToken = await xboxManager.getMinecraft();
  saveRefresh(xboxManager);
  return { token: mcToken, profile: profileFrom(mcToken) };
}

async function silent() {
  const refresh = loadRefresh();
  if (!refresh) return null;
  try {
    const authManager = new Auth("select_account");
    const xboxManager = await authManager.refresh(refresh);
    const mcToken = await xboxManager.getMinecraft();
    saveRefresh(xboxManager);
    return { token: mcToken, profile: profileFrom(mcToken) };
  } catch (e) {
    console.warn("[auth] reconnexion silencieuse échouée:", e.message);
    return null;
  }
}

function logout() {
  try {
    fs.unlinkSync(paths.accountFile);
  } catch {
    /* déjà absent */
  }
}

module.exports = { login, silent, logout };
