# Error log

## [2026-09-09 15:27] — Client crash: "Registry is already frozen" (cobblenav)
**Context:** A player's client crashed during initial resource/model load (NeoForge loading overlay), MC 1.21.1 / NeoForge 21.1.248, season 10 pack.
**Error:** `java.lang.ExceptionInInitializerError` -> `IllegalStateException: Registry is already frozen`, at `cobblenav 2.3.3 CobblenavItems.<clinit>` creating the Pokenav `Item`, triggered from `ModelBakery.<init>` whose mixin stack includes `modernfix perf.dynamic_resources.ModelBakeryMixin`.
**Root cause:** The pack ships `mixin.perf.dynamic_resources=true` in `config/modernfix-mixins.properties` (ModernFix default is false). ModernFix dynamic resources restructures model baking so cobblenav's item class initializes and registers after the registries are frozen -> crash. Known ModernFix dynamic_resources x cobblenav incompatibility. Not a launcher bug: the launcher delivered the pack config faithfully.
**Fix:** Set `mixin.perf.dynamic_resources=false` in `config/modernfix-mixins.properties`. Applied in the CurseForge authoring instance; the pack must be re-exported and republished so all players receive it (the launcher then delivers it via override sync).
**Prevention:** Keep ModernFix `dynamic_resources` disabled while cobblenav is in the pack. When adding ModernFix perf toggles, test a full client model bake before shipping.

Note observed (not the crash cause): the player ran Java 24 (Oracle) with Aikar flags; the pack targets Java 21. The launcher's managed runtime is Adoptium Java 21, so this client used a custom Java path or a different launcher. Recommend Java 21 for stability.

### [2026-09-09 15:59] — Update: the real root cause is Java 24, not dynamic_resources
Setting `dynamic_resources=false` removed ModernFix from the ModelBakery mixin stack (confirmed: the modernfix dynamic_resources mixins are gone from the second crash's transformer list) but the client still crashed with the same `Registry is already frozen` in cobblenav's own `ModelBakeryMixin`. The distinguishing factor for the crashing client is **Java 24** (unsupported by NeoForge 21.1.x); non-crashing players run Java 21. Java 24 changes class-init ordering so cobblenav's `CobblenavItems` initializes at model-bake time (after the item registry froze) instead of during registration.
**Launcher bug:** `findSystemJava` in `src/backend/launch.js` accepted any system Java with major `>= required` (line 91), so a machine with Java 24 was used instead of downloading the managed Java 21. Fixed to require the EXACT major (`=== major`); a too-new system Java is now ignored in favour of the managed runtime.
**Fix for the player right now:** install Adoptium Temurin JRE 21 and set it in launcher Settings -> "Chemin Java", or uninstall Java 24. After the launcher fix ships, the launcher downloads and uses managed Java 21 automatically.

## [2026-09-10] — Launch fails: "Client Minecraft 1.21.1 introuvable (json manquant après installation NeoForge)"
**Context:** A launcher player could not start the game; error at launch prep (not in-game).
**Error:** `neoforge.js ensureVanillaJar` could not find `versions/1.21.1/1.21.1.json`.
**Root cause:** Partial NeoForge install: `install()` treats the install as done as soon as `versions/neoforge-21.1.248/neoforge-21.1.248.json` exists, but the vanilla `1.21.1.json` was missing (interrupted install, likely under the unsupported Java 24). On the next launch, install() skips, and ensureVanillaJar has no vanilla profile to read -> permanent failure.
**Fix:** Made `ensureVanillaJar` self-healing: if the vanilla profile is missing or incomplete, fetch it from the Mojang version manifest (piston-meta) and write `versions/<mc>/<mc>.json`, then download the client jar. No longer depends on the NeoForge installer having produced the vanilla profile.
**Player workaround (current release):** use Java 21, delete `%APPDATA%\RecraftLauncher\instance\versions`, relaunch for a clean NeoForge install.
**Prevention:** Do not treat a NeoForge install as complete on the loader profile alone; the vanilla parent profile must also be present or recoverable.

## [2026-09-11] — Launch fails: all mods report 'minecraft'/'neoforge' MISSING (net.minecraft ClassNotFound)
**Context:** A player's game aborted at mod loading; FML listed `minecraft` and `neoforge` as MISSING dependencies for every mod. Java 21, launcher 1.4.7, client jar present and valid.
**Error:** `net.minecraft.*` / `com.mojang.blaze3d.*` ClassNotFoundException at mixin apply; the `minecraft` mod container never registered.
**Root cause:** The game's classes do NOT come from versions/1.21.1/1.21.1.jar (that is only client-extra/assets, ~26.8 MB). They come from the NeoForge installer's PROCESSOR output: libraries/net/minecraft/client/<neoform>/client-<neoform>-srg.jar (~18.7 MB). That patched client was missing/incomplete on the player's machine (processors did not finish), yet install() considered the install done because only the neoforge profile json was checked. Persisted across a full reset -> processors failing systematically, most likely the player's antivirus quarantining/blocking the generated jars.
**Fix (launcher, 1.4.8):** install() now verifies the patched client (processedClientPresent: a >4 MB client-*-srg.jar under libraries/net/minecraft/client). If missing, it purges versions/<id> + libraries/net/minecraft/client + libraries/net/neoforged/neoform and re-runs the installer; if the patched client still is not produced, it throws a clear message pointing at antivirus / interrupted download instead of launching into "minecraft MISSING".
**Player fix:** add an antivirus exclusion for %APPDATA%\RecraftLauncher (disable real-time protection during the test), delete versions\neoforge-21.1.248 + libraries\net\minecraft\client + libraries\net\neoforged\neoform, relaunch.
**Prevention:** Never treat a NeoForge install as complete on the loader profile alone; require the processor-generated patched client to exist.

## [2026-10-14 18:40] CrowdSec bans players downloading the self-hosted S11 pack
**Context:** full remotePack sync from https://pack.recraft.fr/s11/pack (4157 files).
**Error:** downloads stall after a few hundred files, nginx logs "[Crowdsec] denied ... with 'ban'".
**Root cause:** http-crawl-non_statics, http-probing and http-sensitive-files scenarios treat thousands of pack requests as scraping.
**Fix:** parser whitelist /etc/crowdsec/parsers/s02-enrich/recraft-pack-whitelist.yaml on http_path prefix /s11/pack/ (ptero), then unban.
**Prevention:** any new pack path served through ptero needs the same whitelist before release; test a full sync from outside first.

## [2026-10-14 18:30] S11 crash on startup from S10 personal mods
**Context:** first S11 (Fabric 1.20.1) launch through the launcher
**Error:** replaymod preLaunch ClassNotFoundException com.replaymod.core.DummyChainLoadEntryPoint
**Root cause:** personal mods from S10 (1.21.1 NeoForge jars in usermods/) are re-injected on every launch and kept by the mirror sync
**Fix:** userMods.reconcileTarget disables all personal mods when MC version or loader changes
**Prevention:** any season change must invalidate per-player state tied to the game version

## [2026-10-16] S11 pack build missing house mods in moderation
**Context:** building pack 11.1.0 with build-s11-pack.js
**Error:** "10 CurseForge file(s) not found in the instance"
**Root cause:** house mods freshly uploaded to CurseForge are not in any instance's minecraftinstance.json
**Fix:** optional 4th argument extraFiles.json mapping fileID to a local jar
**Prevention:** ask the modpack session for the uploaded jars plus fileID map before building

## [2026-11-22 18:10] CrowdSec bans players, launcher says "fetch failed"
**Context:** players on launcher 1.5.10 could not sync the S12 pack.
**Error:** "Serveur de modpack injoignable (fetch failed)", then fallback to "Modpack local v1.0.0".
**Root cause:** an older launcher in CurseForge mode requested /cf/manifest and /mods/<file> on the pack host root. The 404s triggered crowdsecurity/http-probing, which banned the player IP for 4 h. The existing whitelist only covered /s11/pack/.
**Fix:** removed the ban, added /etc/crowdsec/parsers/s02-enrich/recraft-launcher-whitelist.yaml (UA node on /mods/, /cf/, /news.json).
**Prevention:** when a player reports "fetch failed", check `cscli decisions list` on ptero first.

## [2026-11-25 00:00] Pack 4.1.13A published with stale manifest entries
**Context:** Published pack-s12 as s12-4.1.13A after patching only crash_assistant config.
**Error:** Launch stalled after the Java line, sync threw "Pack incomplet sur le serveur : 1 fichier(s) introuvable(s) (ex : config/carryon-common.toml)".
**Root cause:** Five files in pack-s12 had been edited locally (carryon, two ftbquests chapters, ftbquestlocalizer fr_fr, Recraft Tags.zip) without updating size/sha1 in manifest.remote.json. The integrity check rejects them.
**Fix:** Recomputed size/sha1 from the actual files, uploaded only manifest.remote.json.
**Prevention:** Before every pack upload, run a full size+sha1 check of manifest.remote.json against pack-s12 and refuse to publish on any mismatch.

## [2026-12-04 00:00] Fresh install fails with ClassNotFoundException cpw.mods.modlauncher.Launcher
**Context:** New player, launcher fresh install, Forge 1.20.1 47.4.0, managed Java 17.
**Error:** ForgeWrapper Main.main, Caused by java.lang.ClassNotFoundException: cpw.mods.modlauncher.Launcher. Nothing in the log panel before the patch.
**Root cause:** modlauncher-10.0.9.jar on the player's disk was corrupt or truncated. MCLC only checks that a library exists, never its sha1, so it is never repaired.
**Fix:** launch.js verifies size+sha1 of every downloadable library in the cached Forge profile and deletes invalid ones so MCLC re-downloads them. Launch errors are now also written to the log panel.
**Prevention:** Never trust file existence for downloaded jars, always verify the hash given by the profile.

## [2026-12-20 03:00] sed insert silently skipped on a CRLF file
**Context:** inserting a line in main.js with `sed -i '/pattern$/a ...'` from Git Bash
**Error:** no line inserted, and the whole file was rewritten with LF endings
**Root cause:** main.js has CRLF endings in the working copy, so `$` never matched before the `\r`
**Fix:** reverted, then patched with a Python script that splits on `\r\n` and writes CRLF back
**Prevention:** patch CRLF sources with a scratch Python script that asserts the anchor count, never sed -i
