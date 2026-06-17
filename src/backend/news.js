"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");

/**
 * Système d'actualités éditable.
 *
 * Priorité des sources :
 *   1. DISTANT  : <remoteUrl>/news.json  (si la synchro distante est active)
 *      -> permet de mettre à jour les actus pour TOUS les joueurs sans qu'ils
 *         retéléchargent le launcher.
 *   2. LOCAL    : config/news.json       (embarqué, facile à éditer)
 *   3. LEGACY   : config/launcher.json -> content.news
 *
 * Chaque actu : { title, date, body, image }.
 *   - image peut être un chemin relatif au dossier theme/ (ex "assets/news/x.png")
 *     OU une URL http(s) : dans ce cas l'image est téléchargée et mise en cache
 *     localement (la CSP du renderer n'autorise que des fichiers locaux).
 */

const CACHE_DIR = path.join(paths.dataDir, "newscache");

function newsConfigPath() {
  return path.join(paths.configDir, "news.json");
}

async function readLocal() {
  try {
    const raw = await fsp.readFile(newsConfigPath(), "utf-8");
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : data.news || [];
  } catch {
    return null;
  }
}

async function readRemote(remoteUrl) {
  if (!remoteUrl) return null;
  const url = remoteUrl.replace(/\/+$/, "") + "/news.json";
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? data : data.news || [];
  } catch {
    return null;
  }
}

function extFromUrl(url) {
  const m = url.split("?")[0].match(/\.(png|jpe?g|gif|webp)$/i);
  return m ? m[0].toLowerCase() : ".img";
}

/** Télécharge une image distante dans le cache local ; renvoie le chemin absolu. */
async function cacheRemoteImage(url) {
  try {
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    const name = crypto.createHash("sha1").update(url).digest("hex") + extFromUrl(url);
    const dest = path.join(CACHE_DIR, name);
    if (fs.existsSync(dest)) return dest;
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(dest, buf);
    return dest;
  } catch {
    return null;
  }
}

/** Normalise le champ image : URL distante -> cache local ; sinon tel quel. */
async function resolveImage(image) {
  if (!image) return "";
  if (/^https?:\/\//i.test(image)) {
    const local = await cacheRemoteImage(image);
    return local || ""; // si échec, on n'affiche pas d'image (CSP)
  }
  return image; // chemin relatif au dossier theme/ (résolu côté renderer)
}

/**
 * Renvoie la liste d'actus prête à afficher (image résolue en chemin local).
 * @param {string} remoteUrl  URL de base du serveur de pack (ou vide)
 * @param {Array}  legacyNews content.news de launcher.json (repli)
 */
async function getNews(remoteUrl, legacyNews) {
  let list = await readRemote(remoteUrl);
  if (!list) list = await readLocal();
  if (!list) list = Array.isArray(legacyNews) ? legacyNews : [];

  const out = [];
  for (const n of list) {
    out.push({
      title: n.title || "",
      date: n.date || "",
      body: n.body || "",
      image: await resolveImage(n.image),
    });
  }
  return out;
}

module.exports = { getNews };
