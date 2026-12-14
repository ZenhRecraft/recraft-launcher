"use strict";

/**
 * Central launcher error codes.
 *
 * Every failure shown to a player goes through this table so the message
 * always carries a short code (easy to quote on Discord), what happened, what
 * to do, and the help page.
 *
 * @author zenh
 */

const HELP_URL = "https://recraft.fr/launcher";

// Player facing text stays in French.
const CODES = {
  "E-NET-PACK": {
    title: "Serveur de modpack injoignable",
    cause: "Le launcher n'arrive pas à joindre le serveur qui héberge le modpack. Ta connexion, un pare-feu ou une coupure de notre côté peut en être la cause.",
    action: "Vérifie ta connexion internet puis clique sur Réessayer. Si ça dure plus de quelques minutes, préviens-nous sur Discord.",
  },
  "E-NET-CDN": {
    title: "Serveurs de Minecraft injoignables",
    cause: "Les serveurs de téléchargement de Minecraft ou de Forge ne répondent pas depuis ta connexion.",
    action: "Vérifie ta connexion, désactive un éventuel VPN ou proxy, puis réessaie.",
  },
  "E-DISK": {
    title: "Espace disque insuffisant",
    cause: "Le disque où le jeu est installé n'a pas assez de place libre pour le modpack.",
    action: "Libère de la place sur ce disque, ou choisis un autre dossier d'installation dans les paramètres, puis réessaie.",
  },
  "E-RAM": {
    title: "Mémoire insuffisante",
    cause: "La mémoire de ton PC ou la mémoire allouée au jeu est trop faible pour ce modpack.",
    action: "Ajuste la mémoire allouée dans les paramètres. Ferme les autres programmes lourds avant de jouer.",
  },
  "E-AV": {
    title: "Fichier bloqué par l'antivirus",
    cause: "Un fichier du jeu a disparu ou a été bloqué juste après son téléchargement. C'est presque toujours l'antivirus.",
    action: "Ajoute le dossier du launcher aux exclusions de ton antivirus, puis clique sur Réparer.",
  },
  "E-JAVA": {
    title: "Problème avec Java",
    cause: "Java n'a pas pu être trouvé, téléchargé ou démarré correctement.",
    action: "Clique sur Réparer. Si tu as choisi un Java dans les paramètres avancés, vide ce champ pour laisser le launcher gérer Java.",
  },
  "E-AUTH": {
    title: "Connexion au compte impossible",
    cause: "La connexion à ton compte Microsoft ou Minecraft a échoué.",
    action: "Déconnecte-toi puis reconnecte-toi. Vérifie que ce compte possède bien Minecraft Java Edition.",
  },
  "E-LOADER": {
    title: "Installation de Forge impossible",
    cause: "Le chargeur de mods n'a pas pu être installé ou préparé.",
    action: "Clique sur Réparer puis relance le jeu.",
  },
  "E-HASH": {
    title: "Fichiers corrompus",
    cause: "Des fichiers téléchargés restent corrompus même après plusieurs essais.",
    action: "Clique sur Réparer. Si l'erreur revient, ajoute le dossier du launcher aux exclusions de ton antivirus.",
  },
  "E-LAUNCH": {
    title: "Le jeu s'est arrêté au démarrage",
    cause: "Minecraft s'est fermé avec une erreur peu après son lancement.",
    action: "Clique sur Réparer puis relance. Si ça recommence, envoie ton journal et donne la référence sur Discord.",
  },
  "E-BAN": {
    title: "Accès temporairement limité",
    cause: "Nos serveurs ont temporairement limité les requêtes venant de ta connexion.",
    action: "Attends une dizaine de minutes puis réessaie. Si le blocage persiste, contacte-nous sur Discord.",
  },
};

class LauncherError extends Error {
  /**
   * @param {string} code   one of CODES
   * @param {string} [detail] technical detail (shown in the log, not the title)
   */
  constructor(code, detail) {
    const info = CODES[code] || CODES["E-LAUNCH"];
    super(info.title + (detail ? " (" + detail + ")" : ""));
    this.name = "LauncherError";
    this.code = CODES[code] ? code : "E-LAUNCH";
    this.detail = detail || "";
  }
}

/** HTTP status that means our own hosts are rate limiting or banning us. */
function isBanStatus(status) {
  return status === 403 || status === 429;
}

/** Extracts an HTTP status from an error message like "HTTP 403 ...". */
function httpStatusOf(err) {
  const m = String((err && err.message) || err || "").match(/HTTP (\d{3})/);
  return m ? parseInt(m[1], 10) : 0;
}

/**
 * Best effort mapping of an arbitrary error to a code.
 * @param {any} err
 * @param {string} [fallback] code used when nothing matches
 */
function classify(err, fallback = "E-LAUNCH") {
  if (err && err.code && CODES[err.code]) return err.code;
  const msg = String((err && err.message) || err || "");
  const sys = err && typeof err.code === "string" ? err.code : "";
  if (sys === "ENOSPC" || /ENOSPC|no space left/i.test(msg)) return "E-DISK";
  if (sys === "EPERM" || sys === "EBUSY" || /EPERM|EBUSY|operation not permitted/i.test(msg)) return "E-AV";
  if (/Java/i.test(msg)) return "E-JAVA";
  if (/Forge|NeoForge|Fabric|loader/i.test(msg)) return "E-LOADER";
  return fallback;
}

/** Plain object sent to the renderer for display. */
function describe(code, detail) {
  const c = CODES[code] ? code : "E-LAUNCH";
  const info = CODES[c];
  return {
    code: c,
    title: info.title,
    cause: info.cause,
    action: info.action,
    help: HELP_URL,
    detail: detail || "",
  };
}

/** One line text version, for logs and plain status lines. */
function format(code, detail) {
  const d = describe(code, detail);
  return `[${d.code}] ${d.title}. ${d.cause} ${d.action} Plus d'aide sur ${d.help}` +
    (d.detail ? ` (détail technique ${d.detail})` : "");
}

module.exports = { HELP_URL, CODES, LauncherError, classify, describe, format, isBanStatus, httpStatusOf };
