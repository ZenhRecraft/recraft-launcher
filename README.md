# Recraft Launcher

Open source launcher for **Minecraft Java** that installs, updates and starts the modpack of the Recraft community server. The current season runs on **NeoForge 1.21.1** (Java 21), the previous one on **Forge 1.20.1** (Java 17). Sign-in goes through the player's own **Microsoft** account.

Launcher Minecraft **Java** libre qui installe, met à jour et lance le modpack du serveur communautaire Recraft. La saison en cours tourne sur **NeoForge 1.21.1** (Java 21), la précédente sur **Forge 1.20.1** (Java 17). La connexion passe par le compte **Microsoft** du joueur.

## Download

### English

The Windows installer is on [recraft.fr/launcher](https://recraft.fr/launcher). The source code is in this repository, under the MIT license.

### Français

L'installateur Windows est sur [recraft.fr/launcher](https://recraft.fr/launcher). Le code source est dans ce dépôt, sous licence MIT.

## Code signing policy

### English

This project is applying to the [SignPath Foundation](https://signpath.org) for free code signing. Installers are not signed yet. Once the application is accepted, releases will use free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Committers, reviewers and approvers are [zenh](https://github.com/ZenhRecraft).
- Only installers built from this repository by GitHub Actions will be signed, and each release will be approved by hand.
- What the launcher sends over the network is described in the [privacy policy](PRIVACY.md).

### Français

Ce projet demande la signature gratuite de la [SignPath Foundation](https://signpath.org). Les installateurs ne sont pas encore signés. Une fois la demande acceptée, la signature sera fournie gratuitement par [SignPath.io](https://signpath.io), avec un certificat de la [SignPath Foundation](https://signpath.org).

- L'écriture, la relecture et l'approbation sont assurées par [zenh](https://github.com/ZenhRecraft).
- Seuls les installateurs compilés depuis ce dépôt par GitHub Actions seront signés, et chaque version sera approuvée à la main.
- Ce que le launcher envoie sur le réseau est décrit dans la [politique de confidentialité](PRIVACY.md).

---

## 🚀 Démarrage rapide (développement)

```powershell
cd "Recraft/launcher"
npm install
npm start
```

## 📦 Générer l'exécutable pour les joueurs

```powershell
npm run dist
```

L'installateur Windows (NSIS) est créé dans `dist/`. Distribuez-le à vos joueurs.

---

## 🧩 Gérer le modpack et les mods (upload manuel)

Tout se passe dans le dossier **`pack/`** (la source de vérité) :

```
pack/
  manifest.json              ← règles de synchro + VERSION du pack
  forge/                     ← l'installateur du loader (Forge 1.20.1, ou NeoForge) (.jar)
  mods/                      ← déposez vos mods .jar ici
  config/  kubejs/  defaultconfigs/  resourcepacks/  shaderpacks/  scripts/
```

À chaque clic sur **JOUER**, le launcher synchronise `pack/` vers l'instance du joueur.

### Ajouter / retirer un mod
1. Glissez (ou supprimez) le `.jar` dans `pack/mods/`.
2. Ouvrez `pack/manifest.json` et **incrémentez `packVersion`** (ex. `1.0.0` → `1.0.1`).
3. Rebuild (`npm run dist`) et redistribuez, **ou** si vous hébergez juste le dossier `pack`, les joueurs reçoivent la mise à jour au prochain lancement.

> `mods` est en mode **miroir** : ajouter un `.jar` l'installe chez tous, le retirer le désinstalle chez tous.
> `config`, `kubejs`, etc. sont recopiés **uniquement quand `packVersion` change** (les réglages locaux du joueur survivent entre deux lancements).

### Changer complètement de modpack
Remplacez le contenu de `pack/mods/` + `pack/config/`, mettez à jour `forge/` si besoin, incrémentez `packVersion`. C'est tout.

### Loader (NeoForge ou Forge)
NeoForge (Minecraft 1.20.5+ / 1.21+) :
1. Téléchargez l'installateur sur https://projects.neoforged.net/neoforged/neoforge
2. Placez `neoforge-XX.X.X-installer.jar` dans `pack/forge/`.
3. Dans `config/launcher.json` → `minecraft` : `loader: "neoforge"`, `neoforgeVersion`, `loaderVersionId` (ex. `neoforge-21.1.248`), `neoforgeInstaller`, `javaMajor: 21`.

Le launcher lance l'installateur NeoForge officiel au premier démarrage (client patché + version générée), puis lance la version via le mode custom. Java 21 est téléchargé et géré automatiquement.

Forge (Minecraft 1.20.1 et antérieurs) :
1. Téléchargez l'installateur sur https://files.minecraftforge.net/
2. Placez `forge-1.20.1-XX.X.X-installer.jar` dans `pack/forge/`.
3. Dans `config/launcher.json` → `minecraft` : `loader: "forge"`, `forgeInstaller`, `forgeVersion`.

---

## 🌍 Mises à jour automatiques du modpack (changer les mods pour TOUT le monde)

**Oui, vous pouvez changer le modpack/les mods de votre côté et les répercuter à tous les joueurs déjà équipés, sans qu'ils réinstallent le launcher.**

Principe : vous hébergez le dossier `pack/` sur un serveur web. À chaque lancement, le launcher compare les empreintes SHA-1 et ne télécharge que ce qui a changé (puis supprime les mods retirés).

### Mise en place (une seule fois)
1. Dans `config/launcher.json`, section `remote` :
   ```json
   "remote": { "enabled": true, "url": "https://recraft.fr/pack" }
   ```
2. Rebuild le launcher (`npm run dist`) et distribuez-le. (Cette étape n'est nécessaire **qu'une fois**.)

### Pousser une mise à jour (à chaque changement de mods)
1. Modifiez `pack/` (ajoutez/retirez des `.jar` dans `pack/mods/`, changez des configs…).
2. **Incrémentez `packVersion`** dans `pack/manifest.json`.
3. `npm run build-manifest` (génère `pack/manifest.remote.json` avec les empreintes).
4. **Uploadez le dossier `pack/`** (avec `manifest.remote.json`) à l'URL configurée.

→ Au prochain clic sur JOUER, **tous les joueurs** reçoivent automatiquement les changements. Aucune réinstallation.

> - `mods` (miroir) : ajout/suppression répercutés intégralement.
> - `config`, `kubejs`, etc. : re-téléchargés uniquement quand `packVersion` change.
> - Si le serveur de pack est injoignable, le launcher ne lance le jeu hors ligne que si le pack installé est exactement la dernière version vue sur le serveur. Sinon il s'arrête avec le code `E-NET-PACK` et un bouton Réessayer. Il ne retombe jamais en silence sur un pack plus ancien.

📖 **Guide détaillé pas à pas (VPS nginx + Azuriom + nettoyage du pack) :
[HEBERGEMENT.md](HEBERGEMENT.md)**

---

## 👥 Compteur de joueurs en ligne

Affiché en haut à droite. Il lit le nombre de joueurs depuis une **API JSON**
(pas de ping du serveur Minecraft). Dans `config/launcher.json` :
```json
"counter": {
  "enabled": true,
  "url": "https://recraft.fr/api/online",
  "jsonPath": "online",
  "refreshSeconds": 60
}
```
- `url` : une page qui renvoie du JSON, ex. `{ "online": 12 }`.
- `jsonPath` : le chemin du nombre dans ce JSON (ex. `online`, ou
  `data.players.online` pour un JSON imbriqué).
- Si l'URL est injoignable ou `enabled:false`, le compteur est simplement masqué.

> Exemple d'endpoint à créer côté Azuriom/site : une route qui expose le nombre
> de joueurs connectés (depuis ta base de données ou AzLink) au format JSON.

---

## ⚡ Connexion directe au serveur

Le bouton **« ⚡ Rejoindre le serveur »** utilise `joinHost` de la configuration distante (`play.recraft.fr` par défaut) et : il lance le jeu **et** connecte
directement le joueur au serveur (via `--quickPlayMultiplayer`). Le bouton
**JOUER** classique reste disponible pour aller au menu principal.

---

## 🎨 Personnaliser l'apparence (thème complet éditable)

| Quoi | Où |
|------|-----|
| Couleurs, logo, fond, slogan, news, liens | `config/launcher.json` |
| CSS complet (a le dernier mot) | `theme/theme.css` |
| Images (fond, logo) | `theme/assets/` |

- Les **couleurs** principales sont des variables CSS dans `launcher.json` (`theme.colors`).
- `theme/theme.css` permet de **tout** surcharger. Bouton **« Recharger le thème »** dans *Paramètres* pour voir le résultat sans relancer.
- Remplacez `theme/assets/background.svg` et `logo.svg` par vos propres images (PNG/JPG/SVG) et mettez à jour les chemins dans `launcher.json`.

---

## ⚙️ Paramètres joueur

Disponibles dans l'onglet *Paramètres*, persistés dans
`%APPDATA%/RecraftLauncher/settings.json` :

- **RAM** min / max allouée à la JVM
- **Résolution** + plein écran
- **Arguments JVM** (avancé)
- **Chemin Java** (vide = géré par le launcher, la saison actuelle sur Forge 1.20.1 requiert Java 17)
- **Dossier du jeu** personnalisé
- Garder le launcher ouvert après le lancement

---

## 🔐 Connexion

Authentification **Microsoft / Minecraft** officielle par code d'appareil (`src/backend/msauth.js`, client Minecraft de confiance, aucune app Azure à créer). Le compte
est mémorisé (reconnexion automatique au démarrage). Aucun mot de passe n'est
stocké, seulement un jeton de rafraîchissement chiffré par Microsoft.

---

## 📁 Structure du projet

```
launcher/
  main.js              Processus principal Electron (IPC, fenêtre)
  preload.js           Pont sécurisé renderer ↔ main
  src/backend/         auth · launch · packManager · settings · config · paths
  src/renderer/        UI (index.html, css/base.css, js/app.js)
  config/launcher.json Branding, infos modpack, serveur, remote (éditable)
  theme/               theme.css + assets/ (logo, fond, icon.ico — éditable)
  pack/                Le modpack (mods, config, forge, manifest)
  scripts/             build-manifest.js (génère le manifeste distant)
```

> L'icône de l'app est `theme/assets/icon.ico` (remplaçable). Utilisée pour la
> fenêtre et l'installateur.

## ❗ Prérequis joueur
- **Java 17** pour Forge 1.20.1 (téléchargé automatiquement si absent, ou configuré dans Paramètres).
- Un compte **Minecraft Java** Microsoft valide.

---

## Support, errors and remote config

### English

**Error codes.** Every failure shown to a player carries a code, a cause, an action and a link to https://recraft.fr/launcher. The error box offers Retry, Repair and "Envoyer mon journal". Codes live in `src/backend/errors.js`.

| Code | Meaning |
|------|---------|
| `E-NET-PACK` | Pack host unreachable or invalid manifest, and the installed pack is not the latest version |
| `E-NET-CDN` | Mojang or Forge download servers unreachable |
| `E-DISK` | Not enough free disk space (pack size plus margin) |
| `E-RAM` | Not enough physical memory, or allocation too close to it |
| `E-AV` | A file is locked or blocked, usually by an antivirus |
| `E-JAVA` | Java could not be installed or started |
| `E-AUTH` | Microsoft or Minecraft sign-in failed |
| `E-LOADER` | Forge install or Forge libraries failed |
| `E-HASH` | A downloaded file does not match its checksum |
| `E-LAUNCH` | The game failed to start or crashed early |
| `E-BAN` | The pack host refused the connection (HTTP 403 or 429) |

**Pre-flight.** Before an install, update or repair the launcher checks free disk space (pack size plus `diskMarginGb`, or `defaultPackSizeGb` when the size is unknown), physical RAM against `minPhysicalRamGb` and the RAM setting, and reaches the pack host and the `cdnCheckUrls` within 5 seconds.

**Repair.** Settings and the error box have a Repair button. It hashes every pack file, downloads missing or corrupt ones, checks Forge libraries and Java, then reports what it fixed.

**Remote config.** `launcher-config.json` is fetched next to the pack manifest (`<remote.url>/launcher-config.json`) at start and before each launch, and cached in `%APPDATA%/RecraftLauncher/remote-config.json`. Missing keys or keys of the wrong type fall back to these defaults.

| Key | Default |
|-----|---------|
| `telemetry` | `true` |
| `telemetryUrl` | `https://pack.recraft.fr/t` |
| `logUploadUrl` | `https://pack.recraft.fr/journal` |
| `joinHost` | `play.recraft.fr` |
| `servers` | `[{ "name": "Recraft", "address": "play.recraft.fr", "open": true }]` |
| `minPhysicalRamGb` | `6` |
| `diskMarginGb` | `1.5` |
| `defaultPackSizeGb` | `3` |
| `cdnCheckUrls` | Mojang version manifest and the Forge maven |

The in-game server list (`servers.dat`) only holds the `open` servers of this list. Closed ones and old aliases are removed.

**Anonymous telemetry.** Fire and forget GET with a 3 second timeout, `telemetryUrl?e=<event>&c=<code>&v=<launcher version>&os=<platform>&p=<season>&s=<random id per run>`. Events are `app_start`, `preflight_fail`, `login_ok`, `login_fail`, `sync_start`, `sync_ok`, `sync_fail`, `repair`, `launch`, `game_crash`, `game_exit`. No account name, uuid or address is sent. Players can turn it off in Settings ("Statistiques anonymes"), and `telemetry: false` turns it off for everyone.

**Log upload.** "Envoyer mon journal" POSTs `text/plain; charset=utf-8` (512 KB max) to `logUploadUrl` with headers `X-Recraft-Code` (error code or `none`) and `X-Recraft-Version`. The body holds the launcher log of the session and the last 400 lines of `latest.log`, with tokens and the Windows home folder masked. The server answers `{"ref":"ABC123"}` (3 to 32 letters, digits or dashes) and the player gives that reference on Discord.

### Français

**Codes d'erreur.** Chaque échec affiché au joueur porte un code, une cause, une action et un lien vers https://recraft.fr/launcher. La fenêtre d'erreur propose Réessayer, Réparer et « Envoyer mon journal ». Les codes sont dans `src/backend/errors.js`, la liste est dans le tableau anglais ci-dessus.

**Vérifications avant installation.** Avant une installation, une mise à jour ou une réparation, le launcher contrôle l'espace disque libre (taille du pack plus `diskMarginGb`, ou `defaultPackSizeGb` si la taille est inconnue), la RAM physique par rapport à `minPhysicalRamGb` et au réglage de RAM, et joint le serveur de pack et les `cdnCheckUrls` en moins de 5 secondes.

**Réparer.** Les paramètres et la fenêtre d'erreur ont un bouton Réparer. Il vérifie l'empreinte de chaque fichier du pack, retélécharge ceux qui manquent ou sont abîmés, contrôle les librairies Forge et Java, puis indique ce qui a été corrigé.

**Configuration distante.** `launcher-config.json` est lu à côté du manifeste du pack (`<remote.url>/launcher-config.json`) au démarrage et avant chaque lancement, puis gardé en cache dans `%APPDATA%/RecraftLauncher/remote-config.json`. Une clé absente ou d'un mauvais type reprend la valeur par défaut du tableau anglais. La liste des serveurs en jeu (`servers.dat`) ne contient que les serveurs `open`.

**Statistiques anonymes.** Requête GET sans attente de réponse, délai de 3 secondes, au format décrit plus haut. Aucun pseudo, uuid ou adresse n'est envoyé. Le joueur peut les couper dans les paramètres, et `telemetry: false` les coupe pour tout le monde.

**Envoi du journal.** « Envoyer mon journal » envoie en POST le journal du launcher et les 400 dernières lignes de `latest.log` (512 Ko au plus, jetons et dossier Windows masqués). Le serveur répond `{"ref":"ABC123"}` et le joueur donne cette référence sur le Discord.

## Seasons side by side

### English

The launcher can hold several seasons at once. Each season has its own game folder, mods folder, Minecraft version, loader and Java. The Microsoft account, RAM and other settings are shared. Switching season never deletes or re-downloads the other one.

**Catalog.** `seasonPacks` in `config/launcher.json` lists the seasons the build knows. Each entry has `id`, `n`, `name`, `url` (the pack folder that holds `manifest.remote.json`), `instanceDir`, `userModsDir`, an optional `slogan`, and a `minecraft` block (`version`, `loader` forge or neoforge, the installer path under `forge/`, `javaMajor`). The remote `launcher-config.json` can carry its own `seasonPacks`. An entry with the same `id` is merged onto the local one, a new complete entry adds a season without a release, and `"enabled": false` hides one. Ids, folder names and installer paths are checked, and pack URLs must be https.

**Default season.** `defaultSeason` in the remote `launcher-config.json` (today `/srv/recraft/s11/launcher-config.json` on the node, served at `https://pack.recraft.fr/s11/pack/launcher-config.json`) picks the season a player gets until they choose one. Without it the local `defaultSeason`, then the newest season, is used. A player's own choice is saved in `settings.json` (`season`) and wins as long as that season is still in the catalog.

**Folders.** A season with `instanceDir: "instance"` keeps the historical folder (`%APPDATA%/RecraftLauncher/instance`, or the custom game folder from Settings) and `usermods`. Any other season goes to `%APPDATA%/RecraftLauncher/<instanceDir>`, or `<custom folder>-<id>` when a custom game folder is set. This is why season 12 players do not download anything again.

**Home button.** "Changer de modpack" on the home screen appears when two or more seasons are listed. It opens a picker with each season, its Minecraft version, its loader and whether it is installed. The choice is refused while the game runs or installs. The pack is installed on the next "Jouer".

**Offline check.** `sync-state.json` records the last pack version seen per pack URL (`byUrl`), so an outdated pack of one season never blocks the other.

**Pack hosting.** Season 12 stays at `/s11/pack/` (the URL launchers up to 1.5.13 read). Season 13 is served at `/s13/pack/` from `/srv/recraft/s13/pack`. Only that pack folder is exposed by nginx, and the CrowdSec pack whitelist covers both paths. Launchers up to 1.5.13 ignore `defaultSeason` and `seasonPacks`, so they stay on season 12 until they update.

### Français

Le launcher peut garder plusieurs saisons installées en même temps. Chaque saison a son dossier de jeu, son dossier de mods perso, sa version de Minecraft, son loader et son Java. Le compte Microsoft, la RAM et les autres réglages sont communs. Changer de saison ne supprime ni ne retélécharge l'autre.

**Catalogue.** `seasonPacks` dans `config/launcher.json` liste les saisons connues du build (champs décrits dans la partie anglaise). Le `launcher-config.json` distant peut fournir ses propres `seasonPacks`. Une entrée de même `id` complète celle du build, une entrée complète ajoute une saison sans nouvelle version du launcher, et `"enabled": false` en masque une.

**Saison par défaut.** `defaultSeason` dans le `launcher-config.json` distant (sur le node `/srv/recraft/s11/launcher-config.json`) choisit la saison installée tant que le joueur n'en a pas choisi une. Le choix du joueur est gardé dans `settings.json` (`season`).

**Dossiers.** La saison 12 garde le dossier historique `instance` et `usermods`, donc rien n'est retéléchargé. Les autres saisons vont dans `%APPDATA%/RecraftLauncher/instance-<id>`, ou `<dossier perso>-<id>` si un dossier de jeu perso est réglé.

**Bouton d'accueil.** « Changer de modpack » apparaît dès que deux saisons sont proposées. Le choix est refusé pendant que le jeu tourne ou s'installe, et le pack s'installe au prochain clic sur « Jouer ».

**Hébergement.** La saison 12 reste sur `/s11/pack/`, la saison 13 est servie sur `/s13/pack/` depuis `/srv/recraft/s13/pack`. Les launchers jusqu'à 1.5.13 ignorent les nouvelles clés et restent sur la saison 12 jusqu'à leur mise à jour.
