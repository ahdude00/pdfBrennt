import assert from "node:assert/strict";
import test from "node:test";

import { auditBook } from "../../src/epub/audit.js";
import { image, layout, makeModel, paragraph, text } from "./layout-helpers.mjs";

const block = (content, page = 1) => ({ type: "paragraph", runs: [{ text: content }], page });
const audit = (pages, blocks, removed = []) => auditBook(makeModel(pages), { blocks, report: { removed: { items: removed } } });
const missing = result => result.words.missing.map(({ page, text: word }) => `${page}:${word}`);

test("counts every word and names the lost ones with their page", () => {
  const pages = [[text("Birinci sayfa burada", 50, 60)], [text("İkinci sayfa burada", 50, 60)]];
  const all = audit(pages, [block("Birinci sayfa burada"), block("İkinci sayfa burada", 2)]);
  assert.deepEqual(all.words, { source: 6, placed: 6, removed: 0, missing: [] });
  const lost = audit(pages, [block("Birinci sayfa burada"), block("İkinci burada", 2)]);
  assert.deepEqual(missing(lost), ["2:sayfa"]);
  assert.equal(lost.words.placed, 5);
});

test("a word that stands there twice has to be found twice", () => {
  assert.deepEqual(missing(audit([[text("gel git gel", 50, 60)]], [block("gel git")])), ["1:gel"]);
});

test("a short word inside another one does not count", () => {
  assert.deepEqual(missing(audit([[text("ve kavanoz", 50, 60)]], [block("kavanoz")])), ["1:ve"]);
  assert.deepEqual(missing(audit([[text("ev evler", 50, 60)]], [block("evler")])), ["1:ev"]);
});

test("words joined over a line or page end are found", () => {
  const pages = [[text("uzun kütüpha-", 50, 60), text("nesinde kalan", 50, 72), text("son keli-", 50, 560)], [text("mesi budur", 50, 60)]];
  assert.deepEqual(missing(audit(pages, [block("uzun kütüphanesinde kalan son kelimesi budur")])), []);
});

test("letters painted one by one are one word", () => {
  const letters = [..."Merhaba"].map((letter, index) => text(letter, 50 + index * 5, 60));
  assert.deepEqual(audit([letters], [block("Merhaba")]).words, { source: 1, placed: 1, removed: 0, missing: [] });
});

test("looks into lists, tables, captions, code, notes and drawings", () => {
  const words = "madde alt hücre başlık kod dipnot etiket".split(" ");
  const runs = content => [{ text: content }];
  const blocks = [
    { type: "list", ordered: false, page: 1, items: [{ runs: runs("madde"), children: { ordered: false, items: [{ runs: runs("alt") }] } }] },
    { type: "table", page: 1, rows: [[{ runs: runs("hücre") }]], caption: runs("başlık") },
    { type: "code", page: 1, lines: ["kod"] },
    { type: "note", page: 1, id: "n1", marker: "1", runs: runs("dipnot") },
    { type: "drawing", page: 1, images: [], svg: ['<text x="1" y="2">eti<tspan>ket</tspan></text>'] },
  ];
  assert.deepEqual(audit([words.map((word, index) => text(word, 50, 60 + index * 20))], blocks).words.missing, []);
});

test("numbers of a list painted by the reader count, wrong ones do not", () => {
  const page = [text("3. Üç", 50, 60), text("4. Dört", 50, 72)];
  const list = start => [{ type: "list", ordered: true, start, page: 1, items: [{ runs: [{ text: "Üç" }] }, { runs: [{ text: "Dört" }] }] }];
  assert.deepEqual(missing(audit([page], list(3))), []);
  assert.equal(audit([page], list(1)).words.missing.length, 2);
});

test("what the layout took out on purpose is counted apart", () => {
  const result = audit([[text("Kitap Adı 12", 50, 30), text("Metin", 50, 60)]], [block("Metin")], [{ page: 1, text: "Kitap Adı 12" }]);
  assert.deepEqual(result.words, { source: 4, placed: 1, removed: 3, missing: [] });
});

test("copies that imitate a shadow and invisible doubles count once", () => {
  const word = text("Gölge", 50, 60);
  assert.equal(audit([[word, { ...word, box: word.box.map(value => value + 0.4), base: 60.4 }, { ...word, invisible: true }]], [block("Gölge")]).words.source, 1);
});

test("a lost picture is named, the photo behind recognized text is not", () => {
  const figure = { type: "image", name: "a.png", page: 1, runs: undefined };
  const pages = [[image("a.png", [50, 50, 150, 150]), image("b.png", [50, 200, 150, 300])]];
  assert.deepEqual(audit(pages, [figure]).images, { source: 2, placed: 1, omitted: 0, missing: [{ page: 1, name: "b.png" }] });
  const scan = [image("p.png", [0, 0, 400, 600]), { ...text("Metin", 50, 60), invisible: true }];
  assert.deepEqual(audit([scan], [block("Metin")]).images, { source: 1, placed: 0, omitted: 1, missing: [] });
});

test("a book that lost all its words is told in reasonable time", () => {
  const pages = Array.from({ length: 160 }, (_, page) => paragraph(60, 42, { seed: page * 7 }));
  const other = block(pages.flat().map(item => item.text.replace(/[aeı]/g, "q")).join(" "));
  const start = performance.now();
  const { words } = audit(pages, [other]);
  assert.ok(performance.now() - start < 8000);
  assert.ok(words.missing.length > words.source * 0.5);
});

test("the layout fills the report", () => {
  const { report } = layout([paragraph(60, 6), paragraph(60, 6, { seed: 3 })]);
  assert.equal(report.pages, 2);
  assert.equal(report.words.placed, report.words.source);
  assert.deepEqual(report.images, { source: 0, placed: 0, omitted: 0, missing: [] });
});
