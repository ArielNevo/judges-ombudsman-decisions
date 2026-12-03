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


def page_lines(page):
    raw = page.get_text("rawdict")
    lines = []
    for b in raw["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            chars = []
            for sp in l["spans"]:
                for c in sp["chars"]:
                    x0, y0, x1, y1 = c["bbox"]
                    chars.append((x0, x1, c["c"], sp["size"], (y0 + y1) / 2))
            if chars:
                lines.append(chars)
    # PyMuPDF sometimes splits one visual line into several "lines": merge by baseline.
    merged = []
    for chars in sorted(lines, key=lambda cs: statistics.median(c[4] for c in cs)):
        y = statistics.median(c[4] for c in chars)
        size = statistics.median(c[3] for c in chars)
        if merged and abs(merged[-1][0] - y) < 0.35 * size:
            merged[-1][1].extend(chars)
        else:
            merged.append([y, list(chars), size])
    out = []
    for y, chars, size in merged:
        t = _line_text([(c[0], c[1], c[2], c[3]) for c in chars]).strip()
        if t:
            out.append((y, size, t))
    return out


def pdf_lines(path):
    doc = pymupdf.open(path)
    pages = []
    for p in doc:
        pages.append(page_lines(p))
    return pages, doc.page_count
