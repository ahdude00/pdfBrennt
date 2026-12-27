#!/usr/bin/env python3
"""Does bench.py measure what it says? Builds a perfect EPUB from the HTML truth of a document and copies of it with a
known number of faults, and compares the scores with those numbers. Running heads are counted to within one in twenty:
some words of a head can be mistaken for words the EPUB lost. Paragraphs of the title page turned into headings do
not count as wrong, and a term may share a line with its explanation, which explains the other margins.

    python3 -I tools/epub/selftest.py SET_DIR DOCUMENT_ID
"""
import os, random, sys, tempfile, zipfile
from html import escape

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from align import align  # noqa: E402
from bench import load  # noqa: E402
from measure import spans  # noqa: E402
from sources import read_epub  # noqa: E402


def write(path, blocks):
    """blocks: (tag, text) or ("table", rows)"""
    body = []
    for tag, content in blocks:
        if tag == "table":
            rows = "".join("<tr>" + "".join(f"<td>{escape(cell)}</td>" for cell in row) + "</tr>" for row in content)
            body.append(f"<table>{rows}</table>")
        elif tag == "li":
            body.append(f"<ul><li>{escape(content)}</li></ul>")
        else:
            body.append(f"<{tag}>{escape(content)}</{tag}>")
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("mimetype", "application/epub+zip")
        book.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">'
                      '<rootfiles><rootfile full-path="a.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        book.writestr("a.opf", '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="a.xhtml"/></manifest>'
                      '<spine><itemref idref="a"/></spine></package>')
        book.writestr("a.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><body>' + "\n".join(body) + "</body></html>")


def blocks_of(units):
    blocks, tables = [], {}
    for unit in units:
        if unit.table:
            if unit.table not in tables:
                tables[unit.table] = []
                blocks.append(["table", tables[unit.table]])
            tables[unit.table].append([unit.text, ""])
        else:
            tag = f"h{unit.level}" if unit.kind == "h" else unit.kind if unit.kind in ("li", "pre") else "p"
            blocks.append([tag, unit.text])
    return blocks


def main():
    truth = load(os.path.join(sys.argv[1], sys.argv[2]))
    chance = random.Random(7)
    perfect = blocks_of(truth.units)
    failures = []

    def score(name, blocks, expect):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "a.epub")
            write(path, blocks)
            result = truth.measure(read_epub(path))
        p, h = result["paragraphs"], result["headings"]
        seen = {"recall": result["words"]["recall"], "order": result["words"]["order"], "parF1": p["f1"], "splits": p["splits"],
                "joins": p["joins"], "lost": p["lost"], "ruleSplit": result["rule"]["split"], "ruleJoined": result["rule"]["joined"],
                "headF1": h["f1"], "right": h["right"], "wrong": h["wrong"], "headsLeft": result["heads"]["left"],
                "linesLost": result["lines"]["lost"], "tables": result["tables"]["found"]}
        wrong = {key: (seen[key], low, high) for key, (low, high) in expect.items()
                 if seen[key] is None or not low <= seen[key] <= high}
        print(("ok    " if not wrong else "WRONG ") + name, {k: round(v, 3) if isinstance(v, float) else v for k, v in seen.items()})
        if wrong:
            failures.append(name)
            print("       expected", {key: value[1:] for key, value in wrong.items()})
        return seen

    near = lambda value, slack: (value - slack, value + slack)
    base = score("perfect", perfect, {"recall": (0.999, 1), "parF1": (0.985, 1), "headF1": (0.97, 1),
                                              "headsLeft": (0, 1)})

    listed = [["li", line.text] for line in truth.lines if id(line) in truth.contents and line.tokens
              and line.page <= truth.pages / 5]        # an index with dots stands at the end
    if listed:
        score("perfect, with the printed contents in front", listed + perfect,
              {"headsLeft": (0, 1), "splits": near(base["splits"], 2), "right": near(base["right"], 0)})

    prose = [at for at, (tag, content) in enumerate(perfect) if tag in ("p", "li") and len(content.split()) >= 16]
    count = max(3, len(prose) // 8)

    picked = set(chance.sample(prose, count))
    damaged = []
    for at, (tag, content) in enumerate(perfect):
        words = content.split() if at in picked else None
        damaged += [[tag, " ".join(words[:len(words) // 2])], [tag, " ".join(words[len(words) // 2:])]] if words else [[tag, content]]
    score(f"{count} paragraphs cut in two", damaged, {"splits": near(base["splits"] + count, 1), "joins": near(base["joins"], 1)})

    damaged = []
    for at, (tag, content) in enumerate(perfect):
        words = content.split() if at in picked else None
        damaged += [[tag, " ".join(words[:len(words) // 2])], ["p", "734"], [tag, " ".join(words[len(words) // 2:])]] if words else [[tag, content]]
    score("the same with a number between the halves", damaged, {"splits": near(base["splits"] + count, 1)})

    damaged, joined = [], 0
    for at, (tag, content) in enumerate(perfect):
        if damaged and joined < count and at in prose and at - 1 in prose and damaged[-1][1] == perfect[at - 1][1]:
            damaged[-1] = [tag, damaged[-1][1] + " " + content]
            joined += 1
        else:
            damaged.append([tag, content])
    score(f"{joined} paragraphs glued to the next", damaged, {"joins": near(base["joins"] + joined, 1), "splits": near(base["splits"], 1)})

    score("every word its own paragraph", [["p", word] for tag, content in perfect if tag != "table" for word in content.split()],
          {"parF1": (0, 0.25)})
    score("everything one paragraph", [["p", " ".join(content for tag, content in perfect if tag != "table")]], {"parF1": (0, 0.15)})

    heads = [at for at, (tag, _) in enumerate(perfect) if tag[0] == "h"]
    demoted = set(chance.sample(heads, len(heads) // 5))
    promoted = set(chance.sample(prose, count))
    damaged = [["p" if at in demoted else "h3" if at in promoted else tag, content] for at, (tag, content) in enumerate(perfect)]
    score(f"{len(demoted)} headings lost, {count} invented", damaged,
          {"right": near(base["right"] - len(demoted), 1), "wrong": near(base["wrong"] + count, 3)})

    damaged = [block for at, block in enumerate(perfect) if at not in picked]
    score(f"{count} paragraphs missing", damaged, {"lost": near(base["lost"] + count, max(1, count // 10)), "linesLost": (base["linesLost"] + count, 10 ** 6)})

    middle = len(perfect) // 2
    score("second half before the first", perfect[middle:] + perfect[:middle],
          {"order": (0.4, 0.65), "splits": near(base["splits"], 2), "joins": near(base["joins"], 2)})

    # Running heads: put the printed ones back where the pages change, every second one inside a paragraph.
    by_page = {}
    for line in truth.lines:
        if line.head and line.tokens:
            by_page.setdefault(line.page, []).append(line.text)
    if by_page:
        words, ranges = spans(truth.units)
        place = align(truth.body, words)
        # Pages the HTML does not have (contents, index) are missing here too, and so are their heads.
        size, there = {}, {}
        for page, value in zip(truth.body_pages, place):
            size[page] = size.get(page, 0) + 1
            there[page] = there.get(page, 0) + (value >= 0)
        starts, seen_page = {}, 0
        for at, value in enumerate(place):
            page = truth.body_pages[at]
            if value >= 0 and page > seen_page:
                seen_page = page
                if page in by_page and there[page] >= 0.7 * size[page]:
                    starts[value] = " ".join(by_page[page]), len(by_page[page])
        damaged, inserted, order = [], 0, 0
        table_done = set()
        for unit, (start, end) in zip(truth.units, ranges):
            hits = [value for value in starts if start <= value < end]
            if unit.table:
                if unit.table not in table_done:
                    table_done.add(unit.table)
                    damaged.append(["table", [[other.text, ""] for other in truth.units if other.table == unit.table]])
                continue
            tag = f"h{unit.level}" if unit.kind == "h" else unit.kind if unit.kind in ("li", "pre") else "p"
            text = unit.text
            for value in hits:
                head, lines = starts[value]
                order += 1
                inserted += lines
                if order % 2 or value == start or len(text.split()) < 4 or unit.kind == "h":
                    damaged.append(["p", head])
                else:
                    parts = text.split()
                    at = max(1, min(len(parts) - 1, round((value - start) / max(1, end - start) * len(parts))))
                    text = " ".join(parts[:at] + [head] + parts[at:])
            damaged.append([tag, text])
        score(f"{inserted} heads and feet put back, half of them glued into paragraphs", damaged,
              {"headsLeft": near(inserted, max(2, inserted // 20)), "splits": near(base["splits"], max(2, len(truth.units) // 100))})

    print("\nall as expected" if not failures else f"\nNOT as expected: {failures}")
    sys.exit(bool(failures))


main()
