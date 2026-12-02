"""Download every decision file listed in data/meta_raw.json into docs/files/.
Uses the system curl (gov.il blob storage serves files directly)."""
import json, os, subprocess, sys, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
meta = json.load(open(os.path.join(ROOT, "data", "meta_raw.json"), encoding="utf-8"))
out_dir = os.path.join(ROOT, "docs", "files")
os.makedirs(out_dir, exist_ok=True)

jobs = []
for r in meta["results"]:
    for i, f in enumerate(r["Data"].get("file") or []):
        ext = (f.get("Extension") or "pdf").lower()
        local = f"{r['UrlName']}{'' if i == 0 else '_' + str(i + 1)}.{ext}"
        url = ("https://www.gov.il/BlobFolder/dynamiccollectorresultitem/"
               + urllib.parse.quote(r["UrlName"]) + "/he/" + urllib.parse.quote(f["FileName"]))
        jobs.append((url, os.path.join(out_dir, local), int(f.get("FileSize") or 0)))

def get(job):
    url, path, size = job
    if os.path.exists(path) and os.path.getsize(path) > 0 and (not size or os.path.getsize(path) == size):
        return "skip", path
    for attempt in range(4):
        rc = subprocess.run(["/usr/bin/curl", "-sfL", "-m", "120", "-o", path + ".part", url]).returncode
        if rc == 0 and os.path.getsize(path + ".part") > 0:
            os.replace(path + ".part", path)
            return "ok", path
        time.sleep(2 * (attempt + 1))
    return "FAIL", url

with ThreadPoolExecutor(4) as ex:
    res = list(ex.map(get, jobs))
fails = [p for s, p in res if s == "FAIL"]
print(f"jobs={len(jobs)} ok={sum(s=='ok' for s,_ in res)} skip={sum(s=='skip' for s,_ in res)} fail={len(fails)}")
for f in fails: print("FAIL", f)
