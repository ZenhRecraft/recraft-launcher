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

function serverCompound(name, ip, iconB64) {
  const c = [
    { name: "name", type: nbt.T.STRING, value: name },
    { name: "ip", type: nbt.T.STRING, value: ip },
  ];
  // Icône du serveur (PNG 64x64 en base64) : affiche le logo dans le menu
  // multijoueur sans attendre un ping du serveur.
  if (iconB64) c.push({ name: "icon", type: nbt.T.STRING, value: iconB64 });
  return c;
}

function tagOf(item, key) {
  return Array.isArray(item) ? item.find((t) => t.name === key) : undefined;
}
function ipOf(item) {
  const t = tagOf(item, "ip");
  return t ? String(t.value) : "";
}

/** Signature ordonnée (name|ip|icône?) d'une liste de serveurs, pour détecter un changement. */
function signature(items) {
  return items.map((it) => {
    const n = tagOf(it, "name");
    const ic = tagOf(it, "icon");
    return (n ? String(n.value) : "") + "|" + ipOf(it) + "|" + (ic && ic.value ? "1" : "0");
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
 * @param {{aliases?:string[], icon?:string}} [opts] aliases = adresses obsolètes à
 *        retirer (anciens serveurs d'une saison précédente) ; icon = PNG 64x64 base64.
 * @returns {{changed:boolean, count:number}}
 */
function ensureServers(gameDir, servers, opts = {}) {
  if (!gameDir || !Array.isArray(servers) || !servers.length) {
    return { changed: false, count: 0 };
  }
  const icon = opts.icon || "";
  const aliases = (opts.aliases || []).map((a) => String(a).toLowerCase());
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

  // IPs gérées par nous (adresses config + alias obsolètes), en minuscule.
  const managedIps = new Set([...servers.map((s) => s.address.toLowerCase()), ...aliases]);
  // Serveurs du joueur qui ne sont PAS les nôtres ni des alias (préservés tels quels).
  const others = oldItems.filter((it) => !managedIps.has(ipOf(it).toLowerCase()));
  // Nos serveurs, recréés proprement (nom + icône), dans l'ordre de la config.
  const ours = servers.map((s) => serverCompound(s.name, s.address, icon));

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
