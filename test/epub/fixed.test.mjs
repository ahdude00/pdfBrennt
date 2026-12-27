import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import fontkitModule from "@pdf-lib/fontkit";
import { strFromU8, unzipSync } from "fflate";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractOptions, extractPdf } from "../../src/epub/extract.js";
import { writeFixedEpub } from "../../src/epub/fixed.js";
import { makePdf, trueTypeObjects } from "./make-pdf.mjs";

const fontkit = fontkitModule.default ?? fontkitModule;
const carlito = readFileSync(new URL("../../src/office-fonts/Carlito-Regular.ttf", import.meta.url));

const text = (value, more = {}) => ({
  type: "text", text: value, box: [10, 10, 60, 22], base: 20, size: 12, angle: 0, font: "t1", bold: false, italic: false, mono: false, color: "#000000",
  invisible: false, mark: null, start: [10, 20], svg: `<text x="10" y="20" class="f-t1" font-size="12">${value}</text>`, ...more,
});
const page = (items, more = {}) => ({ number: 1, width: 200, height: 300, items, links: [], structure: null, ...more });
const book = (pages, more = {}) => ({
  title: "Deneme", author: null, language: "tr", outline: [], warnings: [], images: new Map(),
  fonts: new Map([["t1", { name: "Arial-BoldMT", data: null, bold: true, italic: false, mono: false, serif: false }]]),
  pages: pages.map((entry, index) => ({ ...entry, number: index + 1 })), ...more,
});

function open(model) {
  const { bytes, warnings } = writeFixedEpub(model, { now: new Date(0) });
  const files = unzipSync(bytes);
  return { files, warnings, read: name => strFromU8(files[`EPUB/${name}`]) };
}

// Every element is closed in order and every id is there once.
function checkMarkup(xhtml) {
  const stack = [];
  for (const [, closing, name, empty] of xhtml.matchAll(/<(\/?)([A-Za-z][\w:]*)[^>]*?(\/?)>/g)) {
    if (closing) assert.equal(stack.pop(), name);
    else if (!empty) stack.push(name);
  }
  assert.deepEqual(stack, []);
  const ids = [...xhtml.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, id] of xhtml.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.includes(id), `#${id} exists`);
}

const letters = xhtml => xhtml.slice(xhtml.indexOf("<body>")).replace(/<[^>]+>/g, "").trim();

test("each page is one document of the size of the page", () => {
  const { read, files } = open(book([page([text("Bir")]), page([text("İki & üç".replace("&", "&amp;"))], { width: 300.4, height: 200 })]));
  assert.match(read("page-1.xhtml"), /<meta name="viewport" content="width=200, height=300"\/>/);
  assert.match(read("page-2.xhtml"), /content="width=300, height=200"/);
  assert.match(read("page-2.xhtml"), /viewBox="0 0 300.4 200"/);
  assert.match(read("package.opf"), /pre-paginated/);
  assert.equal(letters(read("page-2.xhtml")), "İki &amp; üç");
  for (const name of Object.keys(files).filter(name => name.endsWith(".xhtml"))) checkMarkup(strFromU8(files[name]));
});

test("the contents come from the outline, or else list the pages", () => {
  const pages = [page([text("Bir")]), page([text("İki")])];
  assert.match(open(book(pages)).read("nav.xhtml"), /page-1.xhtml">Sayfa 1<[^]*page-2.xhtml">Sayfa 2</);
  const outline = [{ title: "Giriş", level: 1, page: 2, y: 10 }, { title: "Kayıp", level: 1, page: 9, y: null }];
  const nav = open(book(pages, { outline })).read("nav.xhtml");
  assert.match(nav, /page-2.xhtml">Giriş</);
  assert.doesNotMatch(nav, /Sayfa 1|Kayıp/);
});

test("fonts that are not embedded get a family a reader has", () => {
  const { read, warnings } = open(book([page([text("a"), text("b", { font: "t2" })])], {
    fonts: new Map([
      ["t1", { name: "Arial-BoldMT", data: null, bold: true, italic: false, mono: false, serif: false }],
      ["t2", { name: "Bilinmeyen", data: null, bold: false, italic: true, mono: false, serif: true }],
    ]),
  }));
  assert.match(read("style.css"), /\.f-t1\{font-family:Arial,[^}]*sans-serif;font-weight:bold\}/);
  assert.match(read("style.css"), /\.f-t2\{font-family:serif;font-style:italic\}/);
  assert.deepEqual(warnings, [{ code: "substitute", page: 1, detail: "Bilinmeyen" }]);
});

test("texts stay apart for a search unless a word goes on", () => {
  const word = text("keli", { box: [10, 10, 30, 22] });
  const rest = text("me", { box: [30.2, 10, 40, 22] });
  const next = text("sonra", { box: [50, 10, 70, 22] });
  assert.equal(letters(open(book([page([word, rest, next])])).read("page-1.xhtml")), "kelime\nsonra");
});

test("links surround their text or lie over the page, and unsafe ones are dropped", () => {
  const links = [
    { box: [5, 5, 65, 25], url: "https://ornek.example/?a=1&b=2", page: null, y: null },
    { box: [100, 100, 120, 110], url: null, page: 2, y: 5 },
    { box: [5, 200, 65, 210], url: "javascript:alert(1)", page: null, y: null },
    { box: [5, 220, 65, 230], url: null, page: 7, y: null },
  ];
  const xhtml = open(book([page([text("tıkla")], { links }), page([])])).read("page-1.xhtml");
  checkMarkup(xhtml);
  assert.match(xhtml, /<a xlink:href="https:\/\/ornek\.example\/\?a=1&amp;b=2"><text /);
  assert.match(xhtml, /<a xlink:href="page-2\.xhtml"[^>]*><rect x="100" y="100" width="20" height="10"/);
  assert.equal(xhtml.match(/<a /g).length, 2);
});

test("neighbours share a clip, a clip in the middle keeps its place", () => {
  const clip = (id, inner) => ({ type: "path", box: [0, 0, 9, 9], fill: "#000000", stroke: null, width: 0, mark: null, svg: `<g clip-path="url(#c${id})">${inner}</g>` });
  const defs = new Map([1, 2, 3].map(id => [`c${id}`, `<clipPath id="c${id}"><path d="M${id} 0H9V9"/></clipPath>`]));
  const xhtml = open(book([page([clip(1, "<path d=\"M1 1\"/>"), clip(1, "<path d=\"M2 2\"/>"), clip(2, "<path d=\"M3 3\"/>")], { defs })])).read("page-1.xhtml");
  checkMarkup(xhtml);
  assert.equal(xhtml.match(/<clipPath/g).length, 2);
  assert.match(xhtml, /<g clip-path="url\(#c1\)">\s*<path d="M1 1"\/>\s*<path d="M2 2"\/><\/g>/);
});

test("pictures are stored when a page shows them, with what the PDF says about them", () => {
  const image = { type: "image", name: "img1.png", box: [0, 0, 50, 50], mark: "p1R_mc0", svg: '<image href="images/img1.png" x="0" y="0" width="50" height="50" preserveAspectRatio="none"/>' };
  const file = { width: 1, height: 1, type: "image/png", bytes: new Uint8Array([1, 2, 3]) };
  const structure = { role: "Root", children: [{ role: "Figure", alt: 'Bir "resim" 100$\'dan $& $`', children: [{ id: "p1R_mc0" }] }] };
  const { read, files } = open(book([page([image], { structure })], { images: new Map([["img1.png", file], ["img2.png", file]]) }));
  assert.match(read("page-1.xhtml"), /<image role="img" aria-label="Bir &quot;resim&quot; 100\$'dan \$&amp; \$`" xlink:href="images\/img1\.png"/);
  assert.deepEqual([...files["EPUB/images/img1.png"]], [1, 2, 3]);
  assert.equal(files["EPUB/images/img2.png"], undefined);
});

test("a whole PDF: joined letters, transparent groups, invisible text and the font file", async () => {
  const font = fontkit.create(carlito);
  const glyphs = { fi: font.layout("fi").glyphs[0].id, a: font.glyphForCodePoint(0x61).id, ş: font.glyphForCodePoint(0x15f).id };
  const hex = id => `<${id.toString(16).padStart(4, "0")}>`;
  const objects = {
    ...trueTypeObjects("f1", carlito, { letters: Object.fromEntries(Object.entries(glyphs).map(([letter, id]) => [id, letter])) }),
    half: "<< /ca 0.5 >>",
    group: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 90 90] /Group << /S /Transparency >> /Resources << >>", data: "1 0 0 rg 0 0 50 50 re f 0 0 1 rg 25 25 50 50 re f" },
  };
  const content = `BT /F 12 Tf 20 150 Td ${hex(glyphs.a)} Tj ${hex(glyphs.fi)} Tj ${hex(glyphs["ş"])} Tj 3 Tr 0 -30 Td ${hex(glyphs.a)} Tj ET /H gs /G Do`;
  const task = getDocument({ data: makePdf({ objects, pages: [{ content, resources: "/Font << /F @f1 >> /ExtGState << /H @half >> /XObject << /G @group >>" }] }), verbosity: 0, ...extractOptions });
  const model = await extractPdf(await task.promise, { OPS });
  await task.destroy();
  const { read, files } = open(model);
  const xhtml = read("page-1.xhtml");
  checkMarkup(xhtml);
  assert.equal(letters(xhtml).split(/\s+/)[0], "afiş");
  assert.doesNotMatch(xhtml, /[\ue000-\uf8ff\ufb00-\ufb06]/);
  assert.match(xhtml, /<g opacity="0.5"><path [^>]*#ff0000[^>]*>\s*<path [^>]*#0000ff[^>]*><\/g>/);
  assert.match(xhtml, /<text [^>]*fill-opacity="0"[^>]*>a<\/text>/);
  const [name] = Object.keys(files).filter(file => file.includes("/fonts/"));
  assert.match(read("style.css"), new RegExp(`@font-face\\{font-family:"f-t1";src:url\\(${name.slice(5)}\\)\\}`));
  assert.equal(fontkit.create(Buffer.from(files[name])).layout("fi", { ss01: true }).glyphs[0].id, glyphs.fi);
});
