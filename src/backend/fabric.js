"use strict";

const fsp = require("fs/promises");
const path = require("path");

/**
 * Fabric loader setup.
 *
 * Fabric needs no installer: the official meta API serves a version profile
 * (inheritsFrom the vanilla version, libraries with maven urls). We store it
 * under versions/<id>/<id>.json and minecraft-launcher-core launches it as a
 * custom version, downloading the listed libraries itself.
 */

const META = "https://meta.fabricmc.net/v2/versions/loader";

function versionIdOf(mcVersion, loaderVersion) {
  return `fabric-loader-${loaderVersion}-${mcVersion}`;
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf-8"));
  } catch {
    return null;
  }
}

async function fetchProfile(mcVersion, loaderVersion, attempts = 3) {
  const url = `${META}/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json || !json.id || !Array.isArray(json.libraries)) throw new Error("profil Fabric invalide");
      return json;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw new Error(`Impossible de récupérer Fabric ${loaderVersion} (${lastErr && lastErr.message})`);
}

/**
 * Ensures the Fabric profile exists in gameDir and returns { versionId }.
 * A valid cached profile is reused, so later launches work offline.
 */
async function prepare(gameDir, { mcVersion, loaderVersion }, emit) {
  if (!loaderVersion) throw new Error("Version du loader Fabric absente de la configuration.");
  const versionId = versionIdOf(mcVersion, loaderVersion);
  const dir = path.join(gameDir, "versions", versionId);
  const file = path.join(dir, `${versionId}.json`);

  const cached = await readJson(file);
  if (cached && cached.id === versionId && Array.isArray(cached.libraries) && cached.mainClass) {
    return { versionId };
  }

  emit({ type: "status", payload: "Installation de Fabric…" });
  const profile = await fetchProfile(mcVersion, loaderVersion);
  profile.id = versionId;
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file, JSON.stringify(profile, null, 2), "utf-8");
  emit({ type: "log", payload: `Fabric ${loaderVersion} installé pour Minecraft ${mcVersion}.` });
  return { versionId };
}

module.exports = { prepare, versionIdOf };
