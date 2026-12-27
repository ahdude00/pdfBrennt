#!/usr/bin/env python3
"""Show where a PDF keeps its running heads, so a person can write the bands into the list by hand.

    python3 -I tools/epub/bands.py DOC.pdf

Prints the first and last three text lines of the pages, grouped by height on the page. Nothing here decides
anything: bench.py only believes the "heads" bands somebody looked at and wrote down.
"""
import collections, re, subprocess, sys
from html import unescape

text = subprocess.run(["pdftotext", "-bbox-layout", sys.argv[1], "-"], capture_output=True, check=True).stdout.decode("utf-8", "replace")
groups = collections.defaultdict(list)
pages = re.split(r"<page ", text)[1:]
for number, page in enumerate(pages, 1):
    height = float(re.search(r'height="([\d.]+)"', page)[1])
    lines = []
    for top, bottom, body in re.findall(r'<line xMin="[\d.-]+" yMin="([\d.-]+)" xMax="[\d.-]+" yMax="([\d.-]+)">(.*?)</line>', page, re.S):
        words = " ".join(unescape(word) for word in re.findall(r"<word[^>]*>(.*?)</word>", body))
        lines.append((float(top), float(bottom), words))
    lines.sort()
    for place, (top, bottom, words) in [("top", line) for line in lines[:3]] + [("end", line) for line in lines[-3:]]:
        groups[place, round(top / 4)].append((number, top, bottom, words))
print("pages", len(pages), "height", height)
for (place, _), found in sorted(groups.items()):
    if len(found) >= max(2, len(pages) * 0.04):
        low, high = min(item[1] for item in found), max(item[2] for item in found)
        print(f"{place} y {low:.1f}-{high:.1f} on {len(found)}:", " | ".join(f"{n}:{w[:38]}" for n, _, _, w in found[2:40:6]))
