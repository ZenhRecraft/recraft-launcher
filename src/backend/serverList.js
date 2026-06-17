"use strict";

const fs = require("fs");
const path = require("path");
const nbt = require("./nbt");

/**
 * Pré-ajoute le serveur RE:CRAFT dans la liste multijoueur de l'instance
 * (fichier `servers.dat`, NBT non compressé) sans écraser les serveurs que le
 * joueur aurait déjà ajoutés. Idempotent : n'ajoute pas deux fois la même IP.
 */

function findServersList(root) {
  // root.value = compound (tableau de tags). On cherche la liste "servers".
  if (!root || root.type !== nbt.T.COMPOUND) return null;
  return root.value.find((t) => t.name === "servers" && t.type === nbt.T.LIST) || null;
}

/** Construit le compound d'un serveur (name + ip). */
function serverCompound(name, ip) {
  return [
    { name: "name", type: nbt.T.STRING, value: name },
    { name: "ip", type: nbt.T.STRING, value: ip },
  ];
}

/**
 * Garantit la présence de { name, ip } en tête de servers.dat.
 * @returns {{added:boolean, reason?:string}}
 */
function ensureServer(gameDir, { name, ip }) {
  if (!gameDir || !ip) return { added: false, reason: "missing-args" };
  const file = path.join(gameDir, "servers.dat");

  let root = null;
  if (fs.existsSync(file)) {
    try {
      root = nbt.parse(fs.readFileSync(file));
    } catch {
      root = null; // fichier illisible -> on repart d'un fichier neuf
    }
  }
  if (!root || root.type !== nbt.T.COMPOUND) {
    root = { name: "", type: nbt.T.COMPOUND, value: [] };
  }

  let list = findServersList(root);
  if (!list) {
    list = { name: "servers", type: nbt.T.LIST, value: { type: nbt.T.COMPOUND, items: [] } };
    root.value.push(list);
  }
  if (!list.value || !Array.isArray(list.value.items)) {
    list.value = { type: nbt.T.COMPOUND, items: [] };
  }

  // Déjà présent (même IP) ? On ne touche à rien.
  const already = list.value.items.some((srv) =>
    Array.isArray(srv) && srv.some((tag) => tag.name === "ip" && String(tag.value).toLowerCase() === ip.toLowerCase())
  );
  if (already) return { added: false, reason: "already-present" };

  // On insère en tête (premier de la liste).
  list.value.type = nbt.T.COMPOUND;
  list.value.items.unshift(serverCompound(name, ip));

  try {
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(file, nbt.write(root));
    return { added: true };
  } catch (e) {
    return { added: false, reason: e.message };
  }
}

module.exports = { ensureServer };
