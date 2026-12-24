// Converts the documents of cases/ (written by tools/office/make_word_cases.py) and compares where
// lines and pages break with LibreOffice's own export of the same files (reference.json,
// written by tools/office/word_reference.py).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { convertWord, inspectWord } from "../../src/word/convert.js";
import { fallbackFamily, standInFor } from "../../src/office/fonts.js";
import { OfficeError } from "../../src/office/shared.js";

const read = path => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("reference.json", import.meta.url), "utf8"));

// Two columns side by side read as one line here, so a column that breaks a line earlier
// changes all lines after it. LibreOffice also sets the lines of this document a little closer.
const leastSame = { "5-gelismis.docx": 0.7 };

const asked = [];
async function loadFont(family, face) {
  asked.push(`${family} ${face}`);
  const name = family === fallbackFamily ? "PDFBrenntYedek" : family.replaceAll(" ", "");
  const folder = /Sans|Serif/u.test(name) ? "udf-fonts" : "office-fonts";
  return read(`../../src/${folder}/${name}-${face[0].toUpperCase()}${face.slice(1)}.ttf`);
}

// The words of every page, line by line from top to bottom.
async function pageLines(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    const lines = new Map();
    for (const { str, transform } of items) {
      if (!str.trim()) continue;
      const y = Math.round(transform[5]);
      const key = [...lines.keys()].find(other => Math.abs(other - y) <= 1) ?? y;
      lines.set(key, [...(lines.get(key) ?? []), { x: transform[4], str }]);
    }
    pages.push([...lines].sort(([a], [b]) => b - a).map(([, parts]) => parts.sort((a, b) => a.x - b.x).map(({ str }) => str).join("").replace(/\s+/gu, "")));
  }
  await task.destroy();
  return pages;
}

before(() => {
  globalThis.fetch = url => { throw new Error(`Nothing may be fetched, but this was: ${url}`); };
});

for (const [name, { pages, text }] of Object.entries(reference)) {
  test(`${name}: same pages, text and line breaks as LibreOffice`, async () => {
    const result = await convertWord(read(`cases/${name}`), { loadFont });
    const lines = await pageLines(result.bytes);
    assert.equal(result.pageCount, pages.length);
    assert.equal(lines.length, pages.length);
    const letters = value => [...value.replace(/[^\p{L}\p{N}₺]/gu, "")].sort().join("");
    assert.equal(letters(lines.flat().join("")), letters(text));
    const expected = pages.flat();
    const found = new Set(lines.flat());
    const same = expected.filter(line => found.has(line)).length / expected.length;
    assert.ok(same >= (leastSame[name] ?? 0.9), `only ${Math.round(same * 100)}% of the lines are the same`);
    assert.ok(!result.warnings.some(warning => /kutu olarak|birebir aktarılamadı/u.test(warning)), result.warnings.join("\n"));
  });
}

test("₺ is drawn although the text fonts lack it", async () => {
  asked.length = 0;
  const { bytes } = await convertWord(read("cases/2-rapor.docx"), { loadFont });
  assert.ok(asked.includes(`${fallbackFamily} regular`));
  assert.equal((await pageLines(bytes)).flat().join("").match(/₺/gu).length, 10);
});

test("tracked changes are accepted, hidden text stays out and the result says so", async () => {
  const { bytes, warnings } = await convertWord(read("cases/6-izleme.docx"), { loadFont });
  const text = (await pageLines(bytes)).flat().join("");
  assert.match(text, /EKLENEN/u);
  assert.doesNotMatch(text, /SILINEN|gizli/u);
  assert.ok(warnings.some(warning => warning.includes("izlenen değişiklikler")));
});

test("an added font is used and not reported as replaced", async () => {
  const mono = await loadFont("Liberation Mono", "regular");
  const customFonts = new Map([["times new roman", { family: "Times New Roman", faces: { regular: { bytes: mono, subset: true } } }]]);
  const { bytes, warnings } = await convertWord(read("cases/1-dilekce.docx"), { customFonts, loadFont });
  assert.match(Buffer.from(bytes).toString("latin1"), /LiberationMono/u);
  assert.ok(!warnings.some(warning => warning.includes("Times New Roman")));
});

test("fonts without a twin are reported as approximate", () => {
  assert.deepEqual(standInFor("Calibri"), { family: "Carlito", exact: true });
  assert.deepEqual(standInFor("Georgia"), { family: "Liberation Serif", exact: false });
  assert.deepEqual(standInFor("Bilinmeyen", "roman"), { family: "Liberation Serif", exact: false });
  assert.equal(standInFor("Wingdings"), null);
});

test("a file that is not a Word document is refused", () => {
  assert.throws(() => inspectWord(new TextEncoder().encode("metin")), OfficeError);
  assert.throws(() => inspectWord(new Uint8Array()), OfficeError);
});
