"use strict";

const fs = require("fs");
const path = require("path");
const nbt = require("./nbt");

/**
 * Pré-inscrit les serveurs RE:CRAFT dans la liste multijoueur de l'instance
 * (fichier `servers.dat`, NBT non compressé), en tête et dans l'ordre, SANS
 * écraser les serveurs que le joueur aurait ajoutés lui-même.
 */

function findServersList(root) {
  if (!root || root.type !== nbt.T.COMPOUND) return null;
  return root.value.find((t) => t.name === "servers" && t.type === nbt.T.LIST) || null;
}

function serverCompound(name, ip) {
  return [
    { name: "name", type: nbt.T.STRING, value: name },
    { name: "ip", type: nbt.T.STRING, value: ip },
  ];
}

function tagOf(item, key) {
  return Array.isArray(item) ? item.find((t) => t.name === key) : undefined;
}
function ipOf(item) {
  const t = tagOf(item, "ip");
  return t ? String(t.value) : "";
}

/** Signature ordonnée (name|ip) d'une liste de serveurs, pour détecter un changement. */
function signature(items) {
  return items.map((it) => {
    const n = tagOf(it, "name");
    return (n ? String(n.value) : "") + "|" + ipOf(it);
  }).join("\n");
}

function readRoot(file) {
  if (fs.existsSync(file)) {
    try { return nbt.parse(fs.readFileSync(file)); } catch { /* illisible -> neuf */ }
  }
  return { name: "", type: nbt.T.COMPOUND, value: [] };
}

/**
 * Garantit la présence (en tête, dans l'ordre) des serveurs fournis.
 * Les autres serveurs du joueur sont conservés, à la suite.
 * @param {string} gameDir
 * @param {Array<{name:string,address:string}>} servers
 * @returns {{changed:boolean, count:number}}
 */
function ensureServers(gameDir, servers) {
  if (!gameDir || !Array.isArray(servers) || !servers.length) {
    return { changed: false, count: 0 };
  }
  const file = path.join(gameDir, "servers.dat");
  const root = readRoot(file);
  if (root.type !== nbt.T.COMPOUND) return { changed: false, count: 0 };

  let list = findServersList(root);
  if (!list) {
    list = { name: "servers", type: nbt.T.LIST, value: { type: nbt.T.COMPOUND, items: [] } };
    root.value.push(list);
  }
  if (!list.value || !Array.isArray(list.value.items)) {
    list.value = { type: nbt.T.COMPOUND, items: [] };
  }

  const oldItems = list.value.items;
  const oldSig = signature(oldItems);

  // IPs gérées par nous (en minuscule).
  const managedIps = new Set(servers.map((s) => s.address.toLowerCase()));
  // Serveurs du joueur qui ne sont PAS les nôtres (préservés tels quels).
  const others = oldItems.filter((it) => !managedIps.has(ipOf(it).toLowerCase()));
  // Nos serveurs, recréés proprement (nom normalisé), dans l'ordre de la config.
  const ours = servers.map((s) => serverCompound(s.name, s.address));

  const newItems = [...ours, ...others];
  const changed = signature(newItems) !== oldSig;

  if (changed) {
    list.value.type = nbt.T.COMPOUND;
    list.value.items = newItems;
    try {
      fs.mkdirSync(gameDir, { recursive: true });
      fs.writeFileSync(file, nbt.write(root));
    } catch {
      return { changed: false, count: 0 };
    }
  }
  return { changed, count: servers.length };
}

module.exports = { ensureServers };
