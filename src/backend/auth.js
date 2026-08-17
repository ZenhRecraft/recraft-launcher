"use strict";

const fs = require("fs");
const { safeStorage } = require("electron");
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

// Stockage du refresh token. Chiffré au niveau de l'OS (DPAPI sur Windows,
// Keychain sur macOS, libsecret sur Linux) via Electron safeStorage : une copie
// brute du fichier sur une autre machine devient inutilisable. Repli en clair
// uniquement si le chiffrement OS est indisponible (rare).
function saveAccount(refreshToken) {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    let payload;
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      const enc = safeStorage.encryptString(String(refreshToken)).toString("base64");
      payload = JSON.stringify({ v: 2, enc });
    } else {
      payload = JSON.stringify({ refresh: refreshToken });
    }
    fs.writeFileSync(paths.accountFile, payload, "utf-8");
  } catch (e) {
    console.warn("[auth] sauvegarde du compte impossible :", e.message);
  }
}

function loadRefresh() {
  try {
    const data = JSON.parse(fs.readFileSync(paths.accountFile, "utf-8"));
    // Format chiffré (v2).
    if (data && data.v === 2 && data.enc) {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(data.enc, "base64")) || null;
      }
      return null; // chiffré mais déchiffrement indisponible -> reconnexion requise
    }
    // Ancien format en clair : lu tel quel, puis ré-écrit chiffré au prochain save().
    return (data && data.refresh) || null;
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
