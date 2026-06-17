"use strict";

const fs = require("fs");
const paths = require("./paths");
const msauth = require("./msauth");

/**
 * Authentification Microsoft / Minecraft via le flux "device code" (msauth.js) :
 * pas de fenêtre intégrée (donc pas de blocage Microsoft), client de confiance
 * (donc login_with_xbox accepté). L'utilisateur entre un code sur
 * microsoft.com/link dans son navigateur.
 *
 * - login(onCode) : connexion interactive ; onCode({userCode,url}) sert à
 *   afficher le code au joueur.
 * - silent()      : reconnexion via refresh token (sans interaction).
 * - logout()      : supprime le compte stocké.
 */

function saveAccount(refreshToken) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(paths.accountFile, JSON.stringify({ refresh: refreshToken }), "utf-8");
  } catch (e) {
    console.warn("[auth] sauvegarde du compte impossible :", e.message);
  }
}

function loadRefresh() {
  try {
    return JSON.parse(fs.readFileSync(paths.accountFile, "utf-8")).refresh || null;
  } catch {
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

function profileFrom(token) {
  const mclc = token.mclc();
  return { name: mclc.name, uuid: mclc.uuid };
}

async function login(onCode) {
  const token = await msauth.deviceLogin(onCode);
  saveAccount(token.save());
  return { token, profile: profileFrom(token) };
}

async function silent() {
  const refresh = loadRefresh();
  if (!refresh) return null;
  try {
    const token = await msauth.refresh(refresh);
    saveAccount(token.save());
    return { token, profile: profileFrom(token) };
  } catch (e) {
    console.warn("[auth] reconnexion silencieuse échouée :", e.message || e);
    return null;
  }
}

module.exports = { login, silent, logout };
