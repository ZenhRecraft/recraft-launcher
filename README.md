# Recraft Launcher

Launcher Minecraft **Java** customisable pour le serveur **Recraft** — lance un modpack **NeoForge 1.21.1**, connexion via compte **Microsoft**, modpack et mods gérés manuellement. (Forge 1.20.x reste géré pour les modpacks plus anciens.)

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
  forge/                     ← l'installateur du loader (NeoForge 1.21.1 ou Forge) (.jar)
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
> - Si le serveur est injoignable, le launcher utilise le pack local embarqué (le joueur peut toujours jouer).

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

Si `server.address` est renseigné dans `config/launcher.json`, un bouton
**« ⚡ Rejoindre le serveur »** apparaît : il lance le jeu **et** connecte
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
- **Chemin Java** (vide = auto ; **NeoForge 1.21.1 nécessite Java 21+**, Forge 1.20.1 Java 17+)
- **Dossier du jeu** personnalisé
- Garder le launcher ouvert après le lancement

---

## 🔐 Connexion

Authentification **Microsoft / Minecraft** officielle (via `msmc`). Le compte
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
- **Java 21+** pour NeoForge 1.21.1 (téléchargé automatiquement si absent ; ou configuré dans Paramètres).
- Un compte **Minecraft Java** Microsoft valide.
