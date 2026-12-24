"""Writes test/word/reference.json: where LibreOffice breaks the lines and pages of test/word/cases.

Needs LibreOffice (soffice) with the Carlito, Caladea and Liberation fonts, and pymupdf.

    python tools/office/word_reference.py
"""
import json
import subprocess
import tempfile
from pathlib import Path

import pymupdf

TESTS = Path(__file__).parents[2] / "test/word"


def lines(page):
    rows = []
    for x, top, _, bottom, word, *_ in sorted(page.get_text("words"), key=lambda word: word[3]):
        row = next((row for row in rows if abs(row[0] - bottom) <= 2.5), None)
        if row:
            row[1].append((x, word))
        else:
            rows.append((bottom, [(x, word)]))
    return ["".join(word for _, word in sorted(words)) for _, words in rows]


result = {}
with tempfile.TemporaryDirectory() as folder:
    # LibreOffice prints tracked changes with their marks, so that document has no reference.
    cases = [path for path in sorted((TESTS / "cases").glob("*.docx")) if "izleme" not in path.name]
    subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", folder, *map(str, cases)], check=True, capture_output=True)
    for case in cases:
        with pymupdf.open(Path(folder) / f"{case.stem}.pdf") as pdf:
            pages = [lines(page) for page in pdf]
        result[case.name] = {"pages": pages, "text": "".join(line for page in pages for line in page)}
(TESTS / "reference.json").write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
