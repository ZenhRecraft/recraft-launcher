"use strict";

const fs = require("fs");
const { Auth } = require("msmc");
const paths = require("./paths");
const configStore = require("./config");
const msauth = require("./msauth");

/**
 * Authentification Microsoft / Minecraft.
 *
 * Deux flux selon config/launcher.json -> auth.clientId :
 *  - clientId défini  : flux NAVIGATEUR moderne (msauth.js, OAuth v2.0 + PKCE
 *    avec ton app Azure). C'est le flux recommandé : pas de fenêtre intégrée
 *    (que Microsoft bloque pour certains comptes avec « Bad user credential »).
 *  - clientId vide    : ancienne fenêtre intégrée via msmc (client par défaut).
 *
 * Les objets token retournés exposent .mclc() (pour minecraft-launcher-core)
 * et .save() (refresh token).
 */

function authClientId() {
  const c = configStore.load();
  return (c.auth && c.auth.clientId ? c.auth.clientId : "").trim();
}

/** Traduit les codes d'erreur msmc en messages clairs (les erreurs msauth sont déjà claires). */
function friendlyAuthError(e) {
  let code = "";
  if (typeof e === "string") code = e;
  else if (e && typeof e.ts === "string") code = e.ts;
  else if (e && typeof e.message === "string") code = e.message;

  let msg;
  if (code === "error.auth.microsoft") msg = "Échec de la connexion Microsoft. Vérifie tes identifiants.";
  else if (code === "error.auth.xboxLive" || code === "error.auth.xsts.userNotFound")
    msg = "Aucun profil Xbox sur ce compte. Crée-en un sur xbox.com.";
  else if (code === "error.auth.xsts.bannedCountry")
    msg = "Xbox Live n'est pas disponible dans le pays de ce compte.";
  else if (code.startsWith("error.auth.xsts.child"))
    msg = "Compte enfant : il doit être rattaché à une famille Microsoft.";
  else if (code === "error.auth.minecraft.login")
    msg = "Échec de l'authentification Minecraft (jeton refusé) — problème technique.";
  else if (code === "error.auth.minecraft.profile" || code === "error.auth.minecraft.entitlements")
    msg = "Impossible de récupérer le profil Minecraft — réessaie, ou vérifie que ce compte possède bien Minecraft Java.";
  else if (code.startsWith("error.auth.minecraft"))
    msg = "Ce compte ne possède pas Minecraft : Java Edition (ou ce n'est pas le bon compte).";
  else if (code.startsWith("error.gui")) msg = "Connexion annulée.";
  else if (e && e.message) return e.message; // msauth & autres : message déjà clair
  else msg = "Échec de la connexion Microsoft. Réessaie.";

  return code && code.startsWith("error.") ? `${msg} [${code}]` : msg;
}

/* ----------------------------- Persistance ------------------------------- */
function saveAccount(refreshToken, clientId) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(
      paths.accountFile,
      JSON.stringify({ refresh: refreshToken, clientId: clientId || "" }),
      "utf-8"
    );
  } catch (e) {
    console.warn("[auth] sauvegarde du compte impossible :", e.message);
  }
}

function loadAccount() {
  try {
    const a = JSON.parse(fs.readFileSync(paths.accountFile, "utf-8"));
    return { refresh: a.refresh, clientId: a.clientId || "" };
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

/* ------------------------------- Connexion ------------------------------- */
async function login(onBrowserOpened) {
  const clientId = authClientId();
  try {
    if (clientId) {
      // Flux navigateur moderne (v2.0 + PKCE).
      const token = await msauth.login(clientId, onBrowserOpened);
      saveAccount(token.save(), clientId);
      return { token, profile: profileFrom(token) };
    }
    // Repli : ancienne fenêtre intégrée msmc.
    const auth = new Auth("select_account");
    const xbox = await auth.launch("electron");
    const token = await xbox.getMinecraft();
    saveAccount(xbox.save(), "");
    return { token, profile: profileFrom(token) };
  } catch (e) {
    throw new Error(friendlyAuthError(e));
  }
}

async function silent() {
  const account = loadAccount();
  if (!account || !account.refresh) return null;

  const clientId = authClientId();
  // Le refresh token est lié au client qui l'a émis : si le flux a changé,
  // on force une reconnexion propre plutôt qu'un échec opaque.
  if ((account.clientId || "") !== clientId) {
    logout();
    return null;
  }

  try {
    if (clientId) {
      const token = await msauth.refresh(clientId, account.refresh);
      saveAccount(token.save(), clientId);
      return { token, profile: profileFrom(token) };
    }
    const auth = new Auth("select_account");
    const xbox = await auth.refresh(account.refresh);
    const token = await xbox.getMinecraft();
    saveAccount(xbox.save(), "");
    return { token, profile: profileFrom(token) };
  } catch (e) {
    console.warn("[auth] reconnexion silencieuse échouée :", e.message || e);
    return null;
  }
}

module.exports = { login, silent, logout };
