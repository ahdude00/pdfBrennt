// The parts of text recognition that run without a browser: how a scan lies, what is kept of
// the engine's words, the engine with its Turkish model, and the text layer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decodePDFRawStream, degrees, PDFDocument, PDFRawStream, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createWorker } from "tesseract.js";
import { estimateSkew, isReliable, pageConfidence, straighten } from "../../src/ocr/geometry.js";
import { addTextLayer } from "../../src/ocr/text-layer.js";

const path = file => fileURLToPath(new URL(file, import.meta.url));
const font = readFileSync(path("../../src/udf-fonts/LiberationSans-Regular.ttf"));

// A page of dark bars with gaps, like lines of words, that go down to the right by an angle.
function bars(angle, { ink = 40, paper = 240, shade = 0 } = {}) {
  const [width, height] = [800, 1000];
  const slope = Math.tan(angle * Math.PI / 180);
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const row = y - x * slope;
      const word = row > 100 && row < 900 && ((row % 20) + 20) % 20 < 9 && x > 80 && x < 720 && (x + Math.floor(row / 20) * 37) % 60 < 48;
      gray[y * width + x] = (word ? ink : paper) - shade * x / width;
    }
  }
  return [gray, width, height];
}

test("the slope of the lines is found", () => {
  for (const angle of [-8, -3, -0.6, 0, 1.3, 5]) assert.ok(Math.abs(estimateSkew(...bars(angle)) - angle) <= 0.2, `${angle}°`);
  assert.ok(Math.abs(estimateSkew(...bars(2, { ink: 190, paper: 215 })) - 2) <= 0.2, "a pale scan");
  assert.ok(Math.abs(estimateSkew(...bars(-2, { shade: 120 })) + 2) <= 0.2, "a photo with a shadow");
});

test("an empty page is not turned", () => {
  assert.equal(estimateSkew(new Uint8Array(800 * 1000).fill(245), 800, 1000), 0);
});

test("points of a straightened page lead back to the scan", () => {
  const { transform: [a, b, c, d, e, f], toPage } = straighten(3, 800, 1000);
  for (const [x, y] of [[0, 0], [400, 500], [790, 30]]) {
    const [backX, backY] = toPage(a * x + c * y + e, b * x + d * y + f);
    assert.ok(Math.hypot(backX - x, backY - y) < 1e-6);
  }
  // A line that goes down by 3° becomes level.
  const level = (x, y) => b * x + d * y + f;
  assert.ok(Math.abs(level(100, 200) - level(700, 200 + 600 * Math.tan(3 * Math.PI / 180))) < 1e-6);
});

test("specks are dropped and doubtful words are kept", () => {
  assert.ok(isReliable({ text: "tazminat", confidence: 30 }));
  assert.ok(!isReliable({ text: "tazminat", confidence: 10 }));
  assert.ok(!isReliable({ text: "lı", confidence: 20 }));
  assert.ok(!isReliable({ text: "—", confidence: 60 }));
  const words = [{ text: "mahkemesine", confidence: 95 }, { text: "l", confidence: 5 }, { text: "—", confidence: 0 }];
  assert.ok(pageConfidence(words) > 90);
  assert.equal(pageConfidence([]), 0);
});

test("the engine reads Turkish without the network", async () => {
  const fetched = globalThis.fetch;
  globalThis.fetch = url => { throw new Error(`Nothing may be fetched, but this was: ${url}`); };
  const model = dirname(fileURLToPath(import.meta.resolve("@tesseract.js-data/tur/package.json")));
  const engine = await createWorker("tur", 1, { langPath: join(model, "4.0.0_best_int"), cacheMethod: "none", gzip: true });
  try {
    const { data } = await engine.recognize(path("tarama.jpg"), {}, { text: true, blocks: true });
    for (const expected of ["İSTANBUL ANADOLU 5. ASLİYE HUKUK", "Ayşe Yılmaz", "Çağrı Öztürk", "Güneş İnşaat", "işçilik alacaklarının", "12345678901"]) {
      assert.ok(data.text.includes(expected), `${expected}\n${data.text}`);
    }
    // recognize.js places the words by these.
    const [line] = data.blocks[0].paragraphs[0].lines;
    for (const key of ["x0", "y0", "x1", "y1"]) assert.equal(typeof line.baseline[key], "number");
    assert.equal(typeof line.words[0].bbox.x0, "number");
    assert.equal(typeof line.words[0].confidence, "number");
  } finally {
    await engine.terminate();
    globalThis.fetch = fetched;
  }
});

// Two scanned pages, the second one shown upright through /Rotate.
async function scan() {
  const document = await PDFDocument.create();
  const image = await document.embedJpg(readFileSync(path("tarama.jpg")));
  document.addPage([400, 300]).drawImage(image, { x: 0, y: 100, width: 400, height: 136 });
  const turned = document.addPage([300, 400]);
  turned.setRotation(degrees(90));
  turned.drawImage(image, { x: 236, y: 0, width: 400, height: 136, rotate: degrees(90) });
  return document.save();
}

async function pageTexts(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    pages.push({ text: items.map(({ str, hasEOL }) => str + (hasEOL ? "\n" : "")).join(""), items: items.filter(({ str }) => str.trim()) });
  }
  await task.destroy();
  return pages;
}

const streams = async bytes => (await PDFDocument.load(bytes, { updateMetadata: false })).context.enumerateIndirectObjects()
  .map(([, object]) => object).filter(object => object instanceof PDFRawStream);

test("words can be found where they are printed, and are not drawn", async () => {
  const words = [
    { text: "DAVACI:", x0: 20, y0: 150, x1: 70, y1: 151, size: 9 },
    { text: "Çağrı", x0: 75, y0: 151, x1: 110, y1: 152, size: 9 },
    { text: "İşçi\u4e2d", x0: 114, y0: 152, x1: 140, y1: 152.5, size: 9 },
  ];
  const upwards = [{ text: "ğüşıöç", x0: 100, y0: 50, x1: 100, y1: 90, size: 8 }];
  const before = await scan();
  const { bytes, pageCount } = await addTextLayer(before, [{ pageNumber: 1, words }, { pageNumber: 2, words: upwards }], font);
  assert.equal(pageCount, 2);
  const [first, second] = await pageTexts(bytes);
  // One phrase: the words are parted by spaces, and a sign that the font lacks is left out.
  assert.match(first.text.replace(/\s+/gu, " "), /DAVACI: Çağrı İşçi/u);
  const found = first.items.find(({ str }) => str.startsWith("DAVACI:"));
  assert.ok(Math.abs(found.transform[4] - 20) < 0.01 && Math.abs(found.transform[5] - 150) < 0.01);
  assert.match(second.text, /ğüşıöç/u);
  assert.ok(Math.abs(second.items[0].transform[0]) < 1e-6 && second.items[0].transform[1] > 0, "text runs up the page");

  const [older, newer] = [await streams(before), await streams(bytes)];
  const drawing = newer.map(stream => Buffer.from(stream.dict.toString().includes("DCTDecode") ? [] : decodePDFRawStream(stream).decode()).toString("latin1"));
  const layers = drawing.filter(text => text.includes("PdfBrenntOcr"));
  assert.equal(layers.length, 2);
  for (const layer of layers) assert.ok(/\b3 Tr\b/u.test(layer) && !/\b[0-24-7] Tr\b/u.test(layer));
  // The scan keeps its bytes.
  const picture = list => Buffer.from(list.find(stream => stream.dict.toString().includes("DCTDecode")).contents);
  assert.ok(picture(older).equals(picture(newer)));
});

test("text that a page already has stays", async () => {
  const document = await PDFDocument.create();
  document.addPage([300, 300]).drawText("IMZA SATIRI", { x: 10, y: 10, size: 8, font: await document.embedFont(StandardFonts.Helvetica) });
  const { bytes } = await addTextLayer(await document.save(), [{ pageNumber: 1, words: [{ text: "kelime", x0: 10, y0: 100, x1: 50, y1: 100, size: 10 }] }], font);
  const [{ text }] = await pageTexts(bytes);
  assert.match(text, /IMZA SATIRI/u);
  assert.match(text, /kelime/u);
});

test("a second text layer leaves the first one readable", async () => {
  const document = await PDFDocument.create();
  document.addPage([300, 200]);
  const word = (text, y) => ({ text, x0: 20, y0: y, x1: 120, y1: y, size: 12 });
  const first = await addTextLayer(await document.save(), [{ pageNumber: 1, words: [word("Merhaba", 150)] }], font);
  const { bytes } = await addTextLayer(first.bytes, [{ pageNumber: 1, words: [word("ÇĞŞ", 100)] }], font);
  const task = getDocument({ data: bytes, verbosity: 0 });
  const { items } = await (await (await task.promise).getPage(1)).getTextContent();
  await task.destroy();
  assert.deepEqual(items.map(({ str }) => str.trim()).filter(Boolean), ["Merhaba", "ÇĞŞ"]);
});
