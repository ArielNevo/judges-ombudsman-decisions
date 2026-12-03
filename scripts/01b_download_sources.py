"""Download the additional sources into docs/files/<source>/.

Sources (listings collected in a browser into data/sources/<key>.json, see README):
  authorized    החלטות הנציב בתלונות שהותרו לפרסום   (gov.il collector authorized-decisions-db)
  opinions      חוות דעת שפורסמו על ידי הנציבות       (gov.il collector opinion-ombudsman-for-judges)
  commissioner  עמדת נציב                            (gov.il collector commissioner)
  book          ריכוז החלטות וחוות דעת (2003–2019)   (one long PDF, split into sections by 02b)
"""
import json
import os
import subprocess
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOK_URL = "https://www.gov.il/BlobFolder/reports/concentration-of-decisions/he/Concentration-of-decisions.pdf"


def jobs():
    out = []
    for key in ("authorized", "opinions", "commissioner"):
        meta = json.load(open(os.path.join(ROOT, "data", "sources", f"{key}.json"), encoding="utf-8"))
        d = os.path.join(ROOT, "docs", "files", key)
        os.makedirs(d, exist_ok=True)
        for r in meta["results"]:
            for i, f in enumerate(r["Data"].get("file") or []):
                ext = (f.get("Extension") or "pdf").lower()
                local = os.path.join(d, f"{r['UrlName']}{'' if i == 0 else '_' + str(i + 1)}.{ext}")
                url = ("https://www.gov.il/BlobFolder/dynamiccollectorresultitem/" + urllib.parse.quote(r["UrlName"])
                       + "/he/" + urllib.parse.quote(f["FileName"]))
                out.append((url, local, int(f.get("FileSize") or 0)))
    os.makedirs(os.path.join(ROOT, "docs", "files", "book"), exist_ok=True)
    out.append((BOOK_URL, os.path.join(ROOT, "docs", "files", "book", "concentration-of-decisions.pdf"), 0))
    return out


def get(job):
    url, path, size = job
    if os.path.exists(path) and os.path.getsize(path) > 0 and (not size or os.path.getsize(path) == size):
        return "skip", path
    for attempt in range(4):
        rc = subprocess.run(["/usr/bin/curl", "-sfL", "-m", "300", "-o", path + ".part", url]).returncode
        if rc == 0 and os.path.getsize(path + ".part") > 0:
            os.replace(path + ".part", path)
            return "ok", path
        time.sleep(2 * (attempt + 1))
    return "FAIL", url


if __name__ == "__main__":
    J = jobs()
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(get, J))
    print(f"jobs={len(J)} ok={sum(s == 'ok' for s, _ in res)} skip={sum(s == 'skip' for s, _ in res)} fail={sum(s == 'FAIL' for s, _ in res)}")
    for s, p in res:
        if s == "FAIL":
            print("FAIL", p)
