# Privacy policy

Recraft Launcher, maintained by zenh. Version française plus bas.

## English

The launcher has no advertising, no third party analytics and no persistent identifier. This page lists everything it sends and where.

### Data that stays on your computer

- Your Microsoft sign-in goes through Microsoft's own page, so the launcher never sees your password. The session token is stored in `%APPDATA%/RecraftLauncher`, encrypted by the operating system when it offers it.
- Your settings, the modpack and the game logs stay in the same folder.

### Anonymous statistics

At start, sign-in, update, launch and exit, the launcher sends one request to `pack.recraft.fr`. It contains the event name, the error code if there is one, the launcher version, the operating system family, the modpack season and a random number that changes at every start and is never saved.

No account name, player identifier or address is sent in it, and the server does not write your IP address. A notice at the first start lets you turn these statistics off, and the setting "Statistiques anonymes" does the same at any time.

### Support logs

Nothing is sent unless you click "Envoyer mon journal". The launcher then sends its own log of the session, the last 400 lines of the game log, the error code, the system version and the amount of memory, 512 KB at most. Session tokens and the path of your home folder are masked before sending. The game log can still contain your player name and the chat lines shown on screen.

The log is only used to help you and is deleted after 30 days.

### Services the launcher contacts

| Service | Why |
|---------|-----|
| Microsoft, Xbox Live and Minecraft services | Sign-in and proof that you own the game |
| Mojang, NeoForge, Forge and Fabric | Download of the game and of the mod loader |
| Azul or Microsoft | Download of Java |
| `pack.recraft.fr` | Modpack, news, remote settings, statistics and support logs |
| `recraft.fr` | Launcher updates and number of players online |
| `mc-heads.net`, `api.mineatar.io` | Picture of your skin, requested with your public Minecraft identifier |

Like any website, these services receive your IP address when they are contacted.

### Removal and questions

Uninstall the launcher and delete `%APPDATA%/RecraftLauncher` to remove all local data. To have a support log deleted sooner, give its reference to the staff on the [Discord server](https://recraft.fr/discord). Other questions can go to the [issues of this repository](https://github.com/ZenhRecraft/recraft-launcher/issues).

## Français

Le launcher ne contient ni publicité, ni outil de statistiques tiers, ni identifiant permanent. Cette page liste tout ce qu'il envoie et à qui.

### Ce qui reste sur ton ordinateur

- La connexion Microsoft passe par la page de Microsoft, le launcher ne voit donc jamais ton mot de passe. Le jeton de session est rangé dans `%APPDATA%/RecraftLauncher`, chiffré par le système quand il le permet.
- Tes réglages, le modpack et les journaux du jeu restent dans le même dossier.

### Statistiques anonymes

Au démarrage, à la connexion, à la mise à jour, au lancement et à la fermeture, le launcher envoie une requête à `pack.recraft.fr`. Elle contient le nom de l'événement, le code d'erreur s'il y en a un, la version du launcher, la famille du système, la saison du modpack et un nombre aléatoire qui change à chaque démarrage et n'est jamais enregistré.

Aucun pseudo, identifiant de joueur ou adresse n'y figure, et le serveur n'écrit pas ton adresse IP. Un message au premier démarrage permet de les couper, et le réglage « Statistiques anonymes » fait la même chose à tout moment.

### Journaux d'assistance

Rien n'est envoyé sans un clic sur « Envoyer mon journal ». Le launcher envoie alors son propre journal de la session, les 400 dernières lignes du journal du jeu, le code d'erreur, la version du système et la quantité de mémoire, 512 Ko au maximum. Les jetons de session et le chemin de ton dossier personnel sont masqués avant l'envoi. Le journal du jeu peut tout de même contenir ton pseudo et les lignes de tchat affichées à l'écran.

Le journal sert uniquement à t'aider et il est supprimé au bout de 30 jours.

### Services contactés

La liste est dans le tableau anglais. Comme n'importe quel site, ces services reçoivent ton adresse IP quand le launcher les contacte.

### Suppression et questions

Désinstalle le launcher et supprime `%APPDATA%/RecraftLauncher` pour effacer toutes les données locales. Pour faire supprimer un journal plus tôt, donne sa référence au staff sur le [Discord](https://recraft.fr/discord). Les autres questions peuvent passer par les [issues de ce dépôt](https://github.com/ZenhRecraft/recraft-launcher/issues).
