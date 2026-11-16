"""Builds the CurseForge archive of the Season 12 pack.

The archive carries no house jar. Every house mod is referenced by its approved
CurseForge file in manifest.json, otherwise CurseForge moderation rejects the pack.
Server-only house mods are never listed.

Usage:
  python build-s12-curseforge.py <packDir> <resolved.json> <version> <out.zip>

@author zenh
"""
import json
import os
import sys
import zipfile

# House mods and third-party jars carried in overrides/mods, as CurseForge files.
CF_FILES = {
    "aap-forge-1.20.1-1.4.2.jar": (1598390, 9633557),
    "rebox-forge-1.20.1-0.8.5.jar": (1585578, 9638561),
    "recraftcore-forge-1.20.1-2.1.11.jar": (1598552, 9638505),
    "dailybingo-forge-1.20.1-0.1.1.jar": (1585584, 9647656),
    "itowt-forge-1.20.1-2.1.1.jar": (1598544, 9647657),
    "recraftevents-forge-1.20.1-1.0.2.jar": (1691761, 9647658),
    "recraftpets-forge-1.20.1-0.2.1.jar": (1634666, 9647663),
    "servergoal-forge-1.20.1-1.2.6.jar": (1575856, 9647665),
    "tmpprotect-forge-1.20.1-1.0.2.jar": (1598399, 9647666),
    "recraftquests-forge-1.20.1-1.1.0.jar": (1807825, 9647667),
    "pvpswitch-forge-1.20.1-1.0.0.jar": (1585563, 9647668),
    "plasmovoice-forge-1.20.1-2.1.17.jar": (467028, 8890188),
}
DROP = ("NeoAuth-",)
SKIP_DIRS = ("mods/",)


def main():
    pack_dir, resolved, version, out = sys.argv[1:5]
    man = json.load(open(os.path.join(pack_dir, "manifest.json"), encoding="utf-8"))
    names = {r["fileID"]: r["fileName"] for r in json.load(open(resolved, encoding="utf-8"))}
    files = [f for f in man["files"] if not names.get(f["fileID"], "").startswith(DROP)]
    dropped = len(man["files"]) - len(files)

    ovr = os.path.join(pack_dir, "overrides")
    local = sorted(os.listdir(os.path.join(ovr, "mods")))
    unknown = [j for j in local if j not in CF_FILES]
    if unknown:
        sys.exit("jar(s) in overrides/mods without a CurseForge file: " + ", ".join(unknown))
    have = {f["projectID"] for f in files}
    for jar in local:
        pid, fid = CF_FILES[jar]
        if pid in have:
            sys.exit(f"{jar}: project {pid} already in the base manifest")
        files.append({"projectID": pid, "fileID": fid, "required": True})

    man.update({"name": "Recraft S12", "version": version, "author": "zenh", "files": files})
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    n = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(man, indent=2))
        for root, _, fs in os.walk(ovr):
            for f in fs:
                full = os.path.join(root, f)
                rel = os.path.relpath(full, ovr).replace(os.sep, "/")
                if rel.startswith(SKIP_DIRS) or f.startswith("."):
                    continue
                z.write(full, "overrides/" + rel)
                n += 1
    print(f"{out}: {len(files)} CurseForge files ({len(local)} added, {dropped} dropped), {n} override files,"
          f" {os.path.getsize(out) / 1048576:.1f} MB")


if __name__ == "__main__":
    main()
