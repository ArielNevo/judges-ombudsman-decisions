#!/usr/bin/env python3
"""Bump the site's release id in every place that carries it, in one step.

    python3 scripts/bump_release.py            # N -> N+1 for code and data URLs
    python3 scripts/bump_release.py --media    # also re-version every docs/media URL (after a new video/poster)
    python3 scripts/bump_release.py --check    # only verify that all places agree; exit 1 if not

Why: browsers and GitHub Pages cache module and data URLs. A release that changes JS, CSS or data
but leaves one ?v= behind ships new code with old data (it happened: the live site showed the old
document count). The places: docs/version.json {"rel"}, the inline `var REL` in index.html,
style.css?v= and main.js?v= in index.html, `const REL = "v=N"` and every import ?v= in docs/js/*.js.
Media URLs (media/*.mp4|jpg|vtt?v=) keep the release in which the file last changed, unless --media.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
# large data files: "name": "h=<hash of the content>" in docs/js, so a release that did not change them costs no new download
HASH_RE = re.compile(r'"([\w.-]+)": "h=([0-9a-f]{8})"')
MEDIA_RE = re.compile(r'(media/[^"\'?\s]+)\?v=(\d+)')


def files():
    return [DOCS / "index.html", DOCS / "accessibility.html", *sorted((DOCS / "js").glob("*.js"))]


def current():
    return int(json.loads((DOCS / "version.json").read_text())["rel"])


def digest(name):
    f = DOCS / "data" / name
    return hashlib.sha256((f if f.exists() else f.with_name(name + ".json")).read_bytes()).hexdigest()[:8]


def check(rel):
    bad = []
    for f in files():
        bad += [f"{f.relative_to(ROOT)}: {m.group(1)} has changed, its hash has not" for m in HASH_RE.finditer(f.read_text(encoding="utf-8")) if digest(m.group(1)) != m.group(2)]
    for f in files():
        s = f.read_text(encoding="utf-8")
        s_code = MEDIA_RE.sub("", s)
        for m in re.finditer(r'\?v=(\d+)|var REL = "(\d+)"|const REL = "v=(\d+)"', s_code):
            v = int(next(g for g in m.groups() if g))
            if v != rel:
                bad.append(f"{f.relative_to(ROOT)}: {m.group(0)}")
        for m in MEDIA_RE.finditer(s):
            if int(m.group(2)) > rel:
                bad.append(f"{f.relative_to(ROOT)}: media ahead of release: {m.group(0)}")
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--media", action="store_true", help="also bump every media URL")
    ap.add_argument("--check", action="store_true", help="verify only")
    ap.add_argument("--to", type=int, help="explicit new release number")
    a = ap.parse_args()
    old = current()
    if a.check:
        bad = check(old)
        print(f"release {old}: " + ("all places agree" if not bad else f"{len(bad)} mismatches"))
        for b in bad:
            print("  ", b)
        sys.exit(1 if bad else 0)
    new = a.to or old + 1
    for f in files():
        s = f.read_text(encoding="utf-8")
        media = {}
        if not a.media:   # protect media URLs from the blanket replacement
            def keep(m):
                media[f"\0{len(media)}\0"] = m.group(0)
                return f"\0{len(media) - 1}\0"
            s = MEDIA_RE.sub(keep, s)
        s = re.sub(r'\?v=\d+', f"?v={new}", s)
        s = re.sub(r'var REL = "\d+"', f'var REL = "{new}"', s)
        s = re.sub(r'const REL = "v=\d+"', f'const REL = "v={new}"', s)
        s = HASH_RE.sub(lambda m: f'"{m.group(1)}": "h={digest(m.group(1))}"', s)
        for k, v in media.items():
            s = s.replace(k, v)
        f.write_text(s, encoding="utf-8")
    (DOCS / "version.json").write_text(json.dumps({"rel": str(new)}) + "\n")
    bad = check(new)
    print(f"release {old} -> {new}" + (" (media re-versioned)" if a.media else "") + ("; all places agree" if not bad else f"; {len(bad)} mismatches"))
    for b in bad:
        print("  ", b)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
