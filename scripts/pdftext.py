"""Rebuild Hebrew lines from character positions.

PyMuPDF's default text order follows the PDF content stream; in these files that leaves sentence
punctuation on the wrong side (".העצימה") and inserts spaces inside words ("החלטות יו"). Here every
line is rebuilt from glyph boxes: glyphs are ordered right-to-left, spaces come only from real gaps,
and runs of digits / Latin letters are turned back to left-to-right (a minimal bidi pass)."""
import re
import statistics

import pymupdf

HEB = re.compile(r"[֐-׿]")
LTR = re.compile(r"[0-9A-Za-z]")
# punctuation that sits between digits inside a number/date and travels with the LTR run
NUM_JOIN = set("./:-,%")
GAP = 0.22
MIRROR = {"(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<"}


def _line_text(chars):
    """chars: list of (x0, x1, c, size) for one visual line. Returns logical-order text."""
    chars = [c for c in chars if c[2] not in ("‏", "‎")]
    if not chars:
        return ""
    # Hebrew documents: any Hebrew letter makes the line right-to-left.
    is_rtl = any(HEB.match(c[2]) for c in chars)
    chars.sort(key=lambda c: -c[0] if is_rtl else c[0])
    out = []
    prev = None
    pending_space = 0.0          # width of a space glyph seen since the previous letter
    for x0, x1, ch, size in chars:
        if ch.isspace():
            pending_space = max(pending_space, x1 - x0)
            continue
        if prev is not None:
            gap = (prev[0] - x1) if is_rtl else (x0 - prev[1])
            # a space glyph counts only if the letters around it are really apart: some PDFs place
            # space glyphs on top of the next letter, which splits words ("החלט ה")
            if (pending_space and gap > 0.35 * pending_space) or gap > GAP * size:
                out.append(" ")
        out.append(ch)
        prev = (x0, x1)
        pending_space = 0.0
    s = "".join(out)
    if not is_rtl:
        return s
    # In RTL reading order, LTR runs (numbers, Latin) came out reversed: flip them back.
    def flip(m):
        return m.group(0)[::-1]
    s = re.sub(r"[0-9A-Za-z](?:[0-9A-Za-z./:\-,%]*[0-9A-Za-z%])?", flip, s)
    return s


LEGACY_DIGITS = set("∞±≤≥¥\u00b5\u03bc∂∑∏π")   # 0-9 of the legacy font, as Mac Roman


def _legacy_char(ch):
    """Old reports (2004-2013) were typeset with a legacy Hebrew font: Windows-1255 bytes that the PDF exposes as
    Mac Roman characters ("˙Â·Èˆ‰"). Hebrew letters sit at 0xE0-0xFA, digits and ASCII punctuation at 0xA0-0xBF
    (ASCII + 0x80). Returns the decoded character, or None if ch is not part of that encoding."""
    ch = {"\u03bc": "\u00b5", "\u2126": "\u03a9"}.get(ch, ch)   # PDFs give Greek mu / ohm for Mac Roman 0xB5 / 0xBD
    try:
        b = ch.encode("mac_roman")[0]
    except (UnicodeEncodeError, IndexError):
        return None
    if ord(ch) < 0x80:
        return None
    if 0xE0 <= b <= 0xFA:
        return chr(0x05D0 + b - 0xE0)
    if 0xA0 <= b <= 0xBF:
        return chr(b - 0x80)
    return None


def _merge(lines):
    """PyMuPDF sometimes splits one visual line into several "lines": join them by baseline, top to bottom."""
    merged = []
    for chars in sorted(lines, key=lambda cs: statistics.median(c[4] for c in cs)):
        y = statistics.median(c[4] for c in chars)
        size = statistics.median(c[3] for c in chars)
        if merged and abs(merged[-1][0] - y) < 0.35 * size:
            merged[-1][1].extend(chars)
        else:
            merged.append([y, list(chars), size])
    return merged


def _by_height(chars):
    """In a file of spreads one "line" can hold several printed lines: split it by height."""
    parts = []
    for c in sorted(chars, key=lambda c: c[4]):
        if parts and c[4] - parts[-1][-1][4] < 0.35 * c[3]:
            parts[-1].append(c)
        else:
            parts.append([c])
    return parts


def page_lines(page, digit_fixes=None, letter_fixes=None):
    raw = page.get_text("rawdict")
    # the 2022 report is a file of spreads: every PDF page holds two report pages side by side, which must not be read across
    W, H = page.rect.width, page.rect.height
    spread = W / 2 if W > 1.3 * H else None
    lines = []
    # fonts that carry the legacy encoding: any span in them with 3+ decodable glyphs and no real Hebrew
    legacy_fonts = set()
    for b in raw["blocks"]:
        for l in b.get("lines", []):
            for sp in l["spans"]:
                cs = [c["c"] for c in sp["chars"]]
                if sum(1 for ch in cs if _legacy_char(ch)) >= 3 and not any("\u05d0" <= ch <= "\u05ea" for ch in cs):
                    legacy_fonts.add(sp["font"])
    # upright lines beside a little turned text: the turned text is the chapter name in the margin. A page that is mostly turned is a table.
    turned = [sum(len(sp["chars"]) for sp in l["spans"]) * (1 if abs(l["dir"][1]) > .5 else -1) for b in raw["blocks"] for l in b.get("lines", [])]
    margin = sum(n for n in turned if n > 0) < .2 * sum(abs(n) for n in turned)
    for b in raw["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            if margin and abs(l["dir"][1]) > .5:              # the chapter name printed along the margin
                continue
            chars = []
            for sp in l["spans"]:
                cs = [c["c"] for c in sp["chars"] if not c["c"].isspace()]
                legacy = sp["font"] in legacy_fonts or (cs and all(ch in LEGACY_DIGITS for ch in cs))
                for c in sp["chars"]:
                    x0, y0, x1, y1 = c["bbox"]
                    ch = c["c"]
                    if legacy:
                        ch = _legacy_char(ch) or ch
                        ch = {"(": ")", ")": "("}.get(ch, ch)   # that font draws brackets mirrored
                    if digit_fixes and ch.isdigit():
                        ch = digit_fixes.get((round(x0, 1), round(y0, 1)), ch)
                    if letter_fixes:                            # by font too: a real space can share its origin with a letter
                        ch = letter_fixes.get((sp["font"], round(c["origin"][0], 1), round(c["origin"][1], 1)), ch)
                    if ord(ch) < 32:
                        ch = " "                                   # legacy fonts use control codes as word spaces
                    chars.append((x0, x1, ch, sp["size"], (y0 + y1) / 2))
            if chars:
                lines.append(chars)
    if spread:
        halves = [[c for c in cs if (c[0] + c[1]) / 2 >= spread] for cs in lines], [[c for c in cs if (c[0] + c[1]) / 2 < spread] for cs in lines]
        merged = [m for h in halves for m in _merge([part for cs in h if cs for part in _by_height(cs)])]
    else:
        merged = _merge(lines)
    out = []
    for y, chars, size in merged:
        t = _line_text([(c[0], c[1], c[2], c[3]) for c in chars]).strip()
        if t:
            out.append((y, size, t))
    return out


def _broken_digit_fonts(doc):
    """Fonts whose ToUnicode table maps digits inconsistently (one digit -> several glyphs). Seen in the
    2003 interim report: "2003" came out as "3002". In those subset fonts the glyph ids are the standard
    ones ('0' = 19 ... '9' = 28), so the digit can be read from the glyph id instead."""
    from collections import defaultdict
    seen = defaultdict(lambda: defaultdict(set))
    for page in doc:
        for sp in page.get_texttrace():
            for ch in sp["chars"]:
                if 48 <= ch[0] <= 57:
                    seen[sp["font"]][ch[0]].add(ch[1])
    broken = set()
    for font, m in seen.items():
        gids = [g for v in m.values() for g in v]
        if any(len(v) > 1 for v in m.values()) and sum(17 <= g <= 28 for g in gids) >= 0.9 * len(gids):
            broken.add(font)
    return broken


def _gid_digit_fixes(page, broken):
    fixes = {}
    for sp in page.get_texttrace():
        if sp["font"] not in broken:
            continue
        for ch in sp["chars"]:
            if 48 <= ch[0] <= 57 and 17 <= ch[1] <= 28:      # standard order: . / 0 1 ... 9
                fixes[(round(ch[3][0], 1), round(ch[3][1], 1))] = "./0123456789"[ch[1] - 17]
    return fixes


def _letter_offsets(doc):
    """Most opinions of 2004-2012 were made with fonts that name no code for the final letters (ם ן ך ף ץ), so these came
    out as control codes or signs ("שופטי#") and were lost. The glyph ids are still in alphabet order, so a font whose
    known letters all sit at one distance from their glyph id tells which letter every other glyph is.
    Returns {font: glyph id of א} for the fonts that need it."""
    from collections import Counter, defaultdict
    seen = defaultdict(Counter)
    for page in doc:
        for sp in page.get_texttrace():
            for ch in sp["chars"]:
                seen[sp["font"]][(ch[0], ch[1])] += 1
    out = {}
    for font, m in seen.items():
        off = Counter()
        for (u, g), n in m.items():
            if 0x5D0 <= u <= 0x5EA:
                off[g - (u - 0x5D0)] += n
        if not off:
            continue
        k, n = off.most_common(1)[0]
        letters = {u for (u, g) in m if 0x5D0 <= u <= 0x5EA and g - (u - 0x5D0) == k}
        lost = any(k <= g <= k + 26 and u == 0xFFFD for (u, g) in m)       # only glyphs without a code: other fonts keep digits there
        if lost and len(letters) >= 5 and n > .97 * sum(off.values()):
            out[font] = k
    return out


def _letter_fixes(page, offsets):
    fixes = {}
    for sp in page.get_texttrace():
        k = offsets.get(sp["font"])
        if k is None:
            continue
        for ch in sp["chars"]:
            if ch[0] != 0xFFFD:
                continue
            at = (sp["font"], round(ch[2][0], 1), round(ch[2][1], 1))
            if k <= ch[1] <= k + 26:
                fixes[at] = chr(0x5D0 + ch[1] - k)
            elif 3 <= ch[1] <= 97:          # the same fonts keep ASCII in its standard order
                fixes[at] = chr(ch[1] + 29)
    return fixes


def _fix_brackets(lines):
    """some files store brackets as they are drawn, which in right-to-left text reads ")כך(": turn a whole page when most pairs are so"""
    t = "\n".join(x[2] for x in lines)
    if len(re.findall(r"\)[^()\n]{1,80}\(", t)) <= len(re.findall(r"\([^()\n]{1,80}\)", t)):
        return lines
    return [(y, size, "".join({"(": ")", ")": "("}.get(ch, ch) for ch in x) if HEB.search(x) else x) for y, size, x in lines]


def pdf_lines(path):
    doc = pymupdf.open(path)
    broken = _broken_digit_fonts(doc)
    offsets = _letter_offsets(doc)
    pages = []
    for p in doc:
        pages.append(_fix_brackets(page_lines(p, _gid_digit_fixes(p, broken) if broken else None,
                                              _letter_fixes(p, offsets) if offsets else None)))
    return pages, doc.page_count
