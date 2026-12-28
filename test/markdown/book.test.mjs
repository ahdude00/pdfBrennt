// The text of a PDF as Markdown, from the blocks that the e-book tool finds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBook } from "../../src/epub/layout/index.js";
import { epubStep } from "../../src/epub/engine.js";
import { bookToMarkdown } from "../../src/markdown/book.js";
import { image, line, makeModel, paragraph, text } from "../epub/layout-helpers.mjs";

const body = markdown => markdown.replace(/^---\n[^]*?\n---\n\n/, "").trimEnd();
const report = { removed: { heads: [] }, words: { missing: [] } };
const write = (blocks, options = {}, more = {}) => bookToMarkdown(makeModel([[image("a.png", [0, 0, 10, 10])]]), { blocks, report: { ...report, ...more } }, { name: "kitap.pdf", folder: "r", ...options });
const run = (content, style = {}) => ({ text: content, ...style });

test("headings, lists, notes and pages", () => {
  const { markdown } = write([
    { type: "heading", level: 2, runs: [run("Giriş", { bold: true })], page: 1 },
    { type: "paragraph", runs: [run("Metin"), run("1", { note: "n1", sup: true }), run(" sürer.")], page: 1 },
    { type: "note", id: "n1", marker: "1", runs: [run("Dipnot")], page: 1 },
    { type: "list", ordered: true, start: 3, items: [{ runs: [run("üç")], children: { ordered: true, numbering: "a", items: [{ runs: [run("alt")] }] } }, { runs: [run("dört")] }], page: 2 },
    { type: "code", lines: ["a = 1", "```"], page: 2 },
  ]);
  assert.equal(body(markdown), "*Sayfa 1*\n\n## Giriş\n\nMetin[^1] sürer.\n\n*Sayfa 2*\n\n3. üç\n    - a) alt\n4. dört\n\n````\na = 1\n```\n````\n\n[^1]: Dipnot");
});

test("tables without a head get an empty one, so that no row is taken for it", () => {
  const cell = (content, more = {}) => ({ runs: [run(content)], header: false, colSpan: 1, rowSpan: 1, ...more });
  const { markdown } = write([
    { type: "table", rows: [[cell("a"), cell("1")], [cell("b"), cell("2")]], page: 1 },
    { type: "table", rows: [[cell("Ad", { header: true }), cell("Sayı", { header: true })], [cell("c"), cell("3")]], page: 1 },
  ]);
  assert.equal(body(markdown), "*Sayfa 1*\n\n|  |  |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\n| Ad | Sayı |\n| --- | --- |\n| c | 3 |");
});

test("what was taken out or found no place is named", () => {
  const more = { removed: { heads: [{ text: "Gizli rapor", pages: [1, 2, 3] }] }, words: { missing: [{ page: 2, text: "kayıp" }, { page: 2, text: "söz" }] } };
  const blocks = [{ type: "paragraph", runs: [run("Metin")], page: 1 }];
  assert.match(write(blocks, {}, more).markdown, /- Gizli rapor \(3 sayfada\)[^]*## Yeri belirlenemeyen metin\n\n- Sayfa 2: kayıp söz/u);
  assert.doesNotMatch(write(blocks, { extras: false }, more).markdown, /Gizli rapor/u);
});

test("pictures and the words of drawings", () => {
  const { markdown, files, drawings } = write([
    { type: "image", name: "a.png", alt: "Logo", page: 1 },
    { type: "drawing", svg: ['<text x="1" y="2" class="f-t1">Satış &amp; kâr</text>', '<path d="M0 0"/>'], alt: "", page: 1 },
  ]);
  assert.equal(body(markdown), "*Sayfa 1*\n\n![Logo](r/1.png)\n\n[Çizim, içindeki yazılar: Satış & kâr]");
  assert.deepEqual([[...files.keys()], drawings], [["r/1.png"], 1]);
});

test("a page from its places to Markdown, through the worker's steps", () => {
  const table = [[0, "Ürün", "Tutar"], [1, "Elma", "120"], [2, "Armut", "85"], [3, "Kiraz", "240"]].flatMap(([index, name, sum]) => [
    text(name, 55, 212 + index * 20), text(sum, 205, 212 + index * 20), line(50, 200 + index * 20, 300, 200 + index * 20),
  ]);
  const model = makeModel([[text("Rapor", 50, 40, { size: 18, bold: true }), ...paragraph(70, 6), ...table, line(50, 280, 300, 280), ...[50, 200, 300].map(x => line(x, 200, x, 280)), ...paragraph(320, 6, { seed: 4 })]]);
  assert.equal(buildBook(structuredClone(model)).report.words.missing.length, 0);
  const { pages, images, ...rest } = model;
  epubStep("start", rest);
  epubStep("add", { pages, images });
  const { markdown, report: { checks } } = epubStep("finish", { mode: "markdown", now: 0, name: "rapor.pdf", folder: null, extras: true });
  assert.match(markdown, /^---\nkaynak: "rapor\.pdf"\ntür: "PDF"\nsayfa_sayısı: 1\n---\n\n\*Sayfa 1\*\n\n# Rapor\n\n/u);
  assert.match(markdown, /\| Ürün \| Tutar \|\n\| --- \| --- \|\n\| Elma \| 120 \|\n\| Armut \| 85 \|\n\| Kiraz \| 240 \|/u);
  assert.deepEqual(checks, []);
});
