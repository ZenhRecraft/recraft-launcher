# Changelog

## English

### 1.5.15 (2026-12-25)

#### Fixed
- Java install no longer depends on a single vendor. The launcher downloads it from Azul, then from Microsoft when Azul does not answer. Installs failed with `E-JAVA` since the Adoptium API went offline on 2026-12-24.
- Every Java archive is checked against the sha256 given by its vendor before it is installed.

### 1.5.14 (2026-12-20)

#### Added
- Seasons side by side. Each season keeps its own game folder, mods, Minecraft version, loader and Java, so switching never re-downloads the other season.
- "Changer de modpack" button on the home screen with a season picker (installed or not, Minecraft version, loader).
- Remote `defaultSeason` and `seasonPacks` keys in `launcher-config.json`, so the default season and the season list change without a release.
- NeoForge seasons. The pre-flight checks reach the NeoForged maven instead of the Forge maven, and the Java version follows the chosen season.
- Season 13 (FTB StoneBlock 4, NeoForge 21.1.268, Java 21) next to season 12 (Society: Sunlit Valley, Forge 47.4.0, Java 17).

#### Changed
- The offline pack check remembers the last pack version per pack URL.
- Personal mods are kept per season.

## Français

### 1.5.15 (2026-12-25)

#### Corrigé
- L'installation de Java ne dépend plus d'un seul fournisseur. Le launcher la télécharge chez Azul, puis chez Microsoft si Azul ne répond pas. Les installations échouaient avec `E-JAVA` depuis la mise hors ligne de l'API Adoptium le 24/12/2026.
- Chaque archive Java est comparée au sha256 donné par son fournisseur avant l'installation.

### 1.5.14 (2026-12-20)

#### Ajouté
- Saisons côte à côte. Chaque saison garde son dossier de jeu, ses mods, sa version de Minecraft, son loader et son Java, donc changer de saison ne retélécharge pas l'autre.
- Bouton « Changer de modpack » sur l'accueil avec le choix de la saison (installée ou non, version de Minecraft, loader).
- Clés distantes `defaultSeason` et `seasonPacks` dans `launcher-config.json`, pour changer la saison par défaut et la liste des saisons sans nouvelle version.
- Saisons NeoForge. Les vérifications avant installation joignent le maven NeoForged à la place du maven Forge, et la version de Java suit la saison choisie.
- Saison 13 (FTB StoneBlock 4, NeoForge 21.1.268, Java 21) à côté de la saison 12 (Society: Sunlit Valley, Forge 47.4.0, Java 17).

#### Modifié
- La vérification hors ligne retient la dernière version du pack pour chaque adresse de pack.
- Les mods perso sont gardés par saison.
