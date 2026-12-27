import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractOptions, extractPdf } from "../../src/epub/extract.js";
import { encodePng } from "../../src/epub/png.js";
import { describeFixed, describeFlow, epubStep } from "../../src/epub/engine.js";

const sentences = [
  "The harbour was quiet when the first boats came back from the open sea.",
  "Nobody on the pier had expected them before noon, and the wind had turned twice.",
  "By evening every net was mended and hung along the wall to dry.",
];

async function samplePdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.TimesRoman);
  for (const [index, sentence] of sentences.entries()) {
    const page = document.addPage([420, 595]);
    page.drawText(`Chapter ${index + 1}`, { x: 50, y: 520, size: 22, font });
    page.drawText(sentence, { x: 50, y: 480, size: 11, font, maxWidth: 320, lineHeight: 15 });
  }
  return document.save();
}

async function modelOf(data) {
  const task = getDocument({ data, ...extractOptions, verbosity: 0 });
  try {
    return await extractPdf(await task.promise, { OPS, progress: () => {} });
  } finally {
    await task.destroy();
  }
}

// Sends a model the way the page does, one portion after another.
function send({ pages, images, ...rest }) {
  epubStep("start", { ...rest, title: "Liman", author: "A & B" });
  for (const page of pages) epubStep("add", { pages: [page] });
  epubStep("add", { images });
}

test("a book sent in portions becomes an EPUB in both modes", async () => {
  for (const mode of ["flow", "fixed"]) {
    send(await modelOf(await samplePdf()));
    const { bytes, preview, report } = epubStep("finish", { mode, now: Date.UTC(2026, 0, 1) });
    const files = unzipSync(bytes);
    const opf = strFromU8(files[Object.keys(files).find(name => name.endsWith(".opf"))]);
    assert.match(opf, /<dc:title[^>]*>Liman</);
    assert.match(opf, /A &amp; B/);
    assert.equal(/pre-paginated/.test(opf), mode === "fixed");
    assert.match(preview, /harbour/);
    assert.doesNotMatch(preview, /<script/i);
    assert.deepEqual(report.kept[0], ["Sayfa", "3"]);
    if (mode === "flow") {
      const text = Object.entries(files).filter(([name]) => name.endsWith(".xhtml")).map(([, file]) => strFromU8(file)).join(" ").replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
      for (const sentence of sentences) assert.ok(text.includes(sentence), sentence);
    }
  }
});

test("a Kindle book holds its drawings as pictures and names one that could not be painted", async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const label of ["Valve", "Pump"]) {
    const page = document.addPage([420, 595]);
    page.drawText(sentences[0], { x: 50, y: 540, size: 11, font, maxWidth: 320, lineHeight: 15 });
    for (const x of [80, 180, 280]) page.drawEllipse({ x, y: 380, xScale: 40, yScale: 30, borderColor: rgb(0, 0, 0.6), borderWidth: 2, color: rgb(0.8, 0.9, 1) });
    for (const x of [120, 220]) page.drawLine({ start: { x, y: 380 }, end: { x: x + 20, y: 380 }, thickness: 2 });
    page.drawText(label, { x: 60, y: 376, size: 10, font });
    page.drawText(sentences[1], { x: 50, y: 250, size: 11, font, maxWidth: 320, lineHeight: 15 });
  }
  send(await modelOf(await document.save()));
  const { drawings } = epubStep("layout");
  assert.equal(drawings.length, 2);
  const { svg } = epubStep("drawing", 0);
  assert.match(svg, /^<svg[^>]* width="\d+" height="\d+">/);
  assert.match(svg, /Valve/);
  epubStep("painted", { index: 0, picture: { type: "image/png", bytes: await encodePng({ width: 2, height: 1, channels: 3, data: new Uint8Array(6) }), width: 2, height: 1 } });
  epubStep("painted", { index: 1, picture: null });
  const { bytes, report } = epubStep("finish", { mode: "flow", kindle: true, now: 0 });
  const files = unzipSync(bytes);
  const text = Object.entries(files).filter(([name]) => /\/(?!nav)[\w-]+\.xhtml$/.test(name)).map(([, file]) => strFromU8(file)).join(" ");
  assert.doesNotMatch(text, /<svg/);
  assert.equal(Object.keys(files).filter(name => name.endsWith(".png")).length, 1);
  assert.match(text, /Pump/);
  assert.deepEqual(report.checks.map(({ kind, pages }) => [kind, pages]), [["unpainted", "2"]]);
});

test("the report names what is missing, doubtful and left out", () => {
  const report = describeFlow({ pages: Array(1200), warnings: [{ code: "image", page: 2 }] }, {
    words: { source: 5400, placed: 4990, removed: 400, missing: [{ page: 7, text: "kayıp" }, { page: 7, text: "söz" }] },
    images: { source: 5, placed: 2, omitted: 2, missing: [{ page: 4, name: "a" }] }, drawings: 0, tables: 2,
    removed: { heads: [{ text: "Bölüm 1", pages: [2, 3, 4, 9] }], pageNumbers: 1180 },
    uncertain: [{ page: 9, kind: "table" }, { page: 8, kind: "table" }, { page: 3, kind: "scan" }, { page: 5, kind: "toString" }],
  });
  assert.deepEqual(report.kept, [["Sayfa", "1.200"], ["Kelime", "4.990 / 5.000"], ["Resim", "2 / 3"], ["Tablo", "2"]]);
  assert.deepEqual(report.checks.map(({ kind, pages }) => [kind, pages]), [["missing", "7"], ["image", "2"], ["picture", "4"], ["scan", "3"], ["table", "8-9"], ["other", "5"]]);
  assert.match(report.removed, /yinelenen 1 üstbilgi veya altbilgi, 1\.180 sayfanın numarası/);
  assert.deepEqual(report.details.map(({ lines }) => lines), [["Sayfa 7: kayıp", "Sayfa 7: söz"], ["Bölüm 1 · sayfa 2-4, 9"]]);
  assert.equal(report.scanned, 1);
});

test("a damaged page has a sentence of its own, other warnings share one", () => {
  const warnings = [{ code: "page", page: 2 }, { code: "substitute", page: 3 }, { code: "shading", page: 1 }, { code: "color", page: 3 }, { code: "form", page: 1 }];
  const { checks } = describeFixed({ pages: [{ number: 1, items: [] }], warnings }, []);
  assert.deepEqual(checks.map(({ kind, pages }) => [kind, pages]), [["page", "2"], ["form", "1"], ["other", "1, 3"]]);
  assert.match(checks[0].text, /hasarlı/);
});

test("a fixed book lists its scanned pages", () => {
  const image = { type: "image", name: "a" };
  const pages = [{ number: 1, items: [image] }, { number: 2, items: [image, { type: "text", text: "yazı" }] }, { number: 3, items: [] },
    { number: 4, items: [image, { type: "text", text: "yazı", invisible: true }] }];
  const report = describeFixed({ pages, warnings: [] }, []);
  assert.deepEqual(report.checks.map(({ kind, pages: numbers }) => [kind, numbers]), [["scan", "1"], ["photo", "4"]]);
  assert.equal(report.scanned, 1);
});
