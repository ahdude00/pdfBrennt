#!/usr/bin/env python3
"""First draft of a hand-made truth for a PDF that has no HTML version.

    python3 -I tools/epub/draft.py DOC.pdf FIRST LAST '{"top": 50, "gap": 1.3, "indent": 8}' > truth.html

The draft cuts at larger gaps, indents and changes of letter height; a person then compares it with the printed pages
and corrects it. "columns" is the x of the gutter
of a two-column page. Blocks: p, h1-h6, li, pre, table. Only the corrected file is used, as SET_DIR/<id>/html/000.html.
"""
import json, os, re, statistics, sys
from html import escape

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sources import read_pdf  # noqa: E402

rules = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
_, lines = read_pdf(sys.argv[1], rules)
lines = [line for line in lines if not line.head and int(sys.argv[2]) <= line.page <= int(sys.argv[3])]
if "columns" in rules:      # x of the gutter: left column first, then the right one
    lines.sort(key=lambda line: (line.page, line.x0 > rules["columns"], line.y0))
normal = statistics.median(line.y1 - line.y0 for line in lines)
lead = statistics.median(b.y0 - a.y0 for a, b in zip(lines, lines[1:]) if a.page == b.page and 0 < b.y0 - a.y0 < 3 * normal)
blocks, last = [], None
for line in lines:
    tall = line.y1 - line.y0
    new = last is None
    if last is not None:
        small = line.text[0].islower() and not re.search(r"[.!?:]$", last.text)
        if last.page != line.page or line.y0 < last.y0 - lead:
            new = not small
        else:
            step, side = line.y0 - last.y0, line.x0 - last.x0
            new = (step > rules.get("gap", 1.3) * lead or abs(tall - (last.y1 - last.y0)) > 0.08 * normal
                   or (rules.get("indent", 8) < side < 40 and not small) or bool(re.match(r"[•◦–·]\s|\d+\.\s|\[\d+\]", line.text)))
            if re.fullmatch(r"[•◦–·]|\[\d+\]", last.text):      # the bullet stands alone, its text follows
                new = False
    if new:
        blocks.append((line.page, tall, [line]))
    else:
        blocks[-1][2].append(line)
    last = line
page = 0
print('<html><head><meta charset="utf-8"></head><body>')
for number, tall, group in blocks:
    if number != page:
        page = number
        print(f"<!-- page {page} -->")
    text = ""
    for line in group:
        text = text[:-1] + line.text if text.endswith("-") and line.text[0].islower() else f"{text} {line.text}".strip()
    name = "h2" if tall > 1.08 * normal else "li" if re.match(r"[•◦–·]\s|\[\d+\]", text) else "p"
    print(f"<{name}>{escape(text, quote=False)}</{name}>")
print("</body></html>")
