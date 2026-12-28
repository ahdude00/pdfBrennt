// Reads the scanned pages of a PDF with Tesseract, in this browser. The engine and its Turkish
// model come from this site.
import { createWorker } from "tesseract.js";
import { openPdfDocument } from "../pdf-preview.js";
import { runPdfOperation } from "../pdf-client.js";
import { estimateSkew, isReliable, pageConfidence, straighten } from "./geometry.js";

const readingDpi = 300;
const layoutDpi = 100;
const probeDpi = 150;
// Canvas sizes that mobile browsers support.
const maxSide = 8192;
const maxPixels = 16 * 1024 * 1024;
// A page with this much text is not a scan, or was recognised before.
const enoughText = 200;
const goodConfidence = 70;
const doubtfulConfidence = 75;
// Below this, the "words" are a picture or handwriting.
const leastConfidence = 35;

const assets = new URL(`${import.meta.env.BASE_URL}ocr/`, document.baseURI).href;

async function startEngine() {
  try {
    const engine = await createWorker("tur", 1, {
      workerPath: `${assets}worker.min.js`, corePath: assets, langPath: assets, workerBlobURL: false, cacheMethod: "none",
      // Failures reach the caller through the promise.
      errorHandler: () => {},
    });
    await engine.setParameters({ user_defined_dpi: String(readingDpi) });
    return engine;
  } catch (cause) {
    throw new Error("Metin tanıma dosyaları yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.", { cause });
  }
}

// Phones run out of memory with several pages at a time.
function laneCount(pages) {
  const phone = window.matchMedia("(pointer: coarse)").matches || (navigator.deviceMemory ?? 8) < 4;
  return Math.min(pages, phone ? 1 : Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2))));
}

function viewportAt(page, dpi, turn) {
  const rotation = (page.rotate + turn) % 360;
  const full = page.getViewport({ scale: dpi / 72, rotation });
  const limit = Math.min(1, maxSide / Math.max(full.width, full.height), Math.sqrt(maxPixels / (full.width * full.height)));
  return limit < 1 ? page.getViewport({ scale: dpi / 72 * limit, rotation }) : full;
}

async function draw(page, canvas, viewport, transform) {
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas, viewport, background: "#fff", ...(transform ? { transform } : {}) }).promise;
}

function grayPixels(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  let ink = 0;
  for (let index = 0; index < gray.length; index += 1) {
    gray[index] = (data[index * 4] * 77 + data[index * 4 + 1] * 151 + data[index * 4 + 2] * 28) >> 8;
    if (gray[index] < 128) ink += 1;
  }
  return { gray, width, height, blank: ink < gray.length * 0.0002 };
}

// The engine would make this file itself, and fail without an answer when it is ended meanwhile.
async function pngBytes(canvas) {
  const blob = await new Promise(resolve => { canvas.toBlob(resolve, "image/png"); });
  if (!blob) throw new Error("Sayfanın görüntüsü hazırlanamadı.");
  return new Uint8Array(await blob.arrayBuffer());
}

// Reads a page that is turned by `turn` degrees. `words` are in the units of the page. `check`
// throws when the visitor has stopped.
async function read(page, canvas, engine, turn, dpi, check) {
  await draw(page, canvas, viewportAt(page, layoutDpi, turn));
  const { gray, width, height, blank } = grayPixels(canvas);
  if (blank) return { words: [], confidence: 0, blank };
  const viewport = viewportAt(page, dpi, turn);
  const { transform, toPage } = straighten(estimateSkew(gray, width, height), viewport.width, viewport.height);
  await draw(page, canvas, viewport, transform);
  const image = await pngBytes(canvas);
  check();
  const { data } = await engine.recognize(image, {}, { text: false, blocks: true });

  const at = (x, y) => viewport.convertToPdfPoint(...toPage(x, y));
  const words = [];
  for (const line of (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))) {
    const { x0, y0, x1, y1 } = line.baseline;
    const slope = x1 === x0 ? 0 : (y1 - y0) / (x1 - x0);
    const height = Math.max(4, line.rowAttributes?.rowHeight ?? line.bbox.y1 - line.bbox.y0) / viewport.scale * 0.85;
    for (const { text, confidence, bbox } of line.words) {
      if (!text.trim()) continue;
      const base = x => at(x, y0 + slope * (x - x0));
      const [start, end] = [base(bbox.x0), base(bbox.x1)];
      words.push({ text: text.trim(), confidence, x0: start[0], y0: start[1], x1: end[0], y1: end[1], size: height });
    }
  }
  return { words, confidence: pageConfidence(words), blank: false };
}

// Reads a page and finds out whether it was scanned sideways or upside down. `guess` is how the
// page before lay.
async function readUpright(page, canvas, engine, guess, check) {
  const first = await read(page, canvas, engine, guess, readingDpi, check);
  if (first.blank || first.confidence >= goodConfidence) return { ...first, turn: guess };
  let best = { turn: guess, confidence: first.confidence };
  for (const turn of [0, 90, 270, 180].filter(value => value !== guess)) {
    const { confidence } = await read(page, canvas, engine, turn, probeDpi, check);
    if (confidence > best.confidence + 10) best = { turn, confidence };
    if (confidence >= 80) break;
  }
  return best.turn === guess ? { ...first, turn: guess } : { ...await read(page, canvas, engine, best.turn, readingDpi, check), turn: best.turn };
}

// Text that the page already has, such as the line of an electronic signature on a scan.
async function existingText(page) {
  const { items } = await page.getTextContent();
  const texts = items.filter(({ str }) => str?.trim());
  return {
    length: texts.reduce((sum, { str }) => sum + str.trim().length, 0),
    covers(x, y) {
      return texts.some(({ transform, width, height }) => {
        const [a, b, , , left, bottom] = transform;
        const scale = Math.hypot(a, b) || 1;
        const [along, across] = [((x - left) * a + (y - bottom) * b) / scale, ((y - bottom) * a - (x - left) * b) / scale];
        return along >= -2 && along <= width + 2 && across >= -height * 0.5 && across <= height * 1.3;
      });
    },
  };
}

function pageList(numbers) {
  const shown = numbers.slice(0, 12).join(", ");
  return numbers.length > 12 ? `${shown} ve ${numbers.length - 12} sayfa daha` : shown;
}

export async function recognizePdf(file, { progress = () => {}, signal } = {}) {
  const stopped = () => new Error("Metin tanıma durduruldu.");
  const check = () => { if (signal?.aborted) throw stopped(); };
  const { pdf, close } = await openPdfDocument(file);
  const engines = [];
  const canvases = [];
  let ended = false;
  // Ending the engines also ends a page that is being read.
  const stop = () => { for (const engine of engines) void engine.terminate(); };
  let onAbort;
  try {
    const scanned = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      check();
      const page = await pdf.getPage(number);
      const text = await existingText(page);
      if (text.length < enoughText) scanned.push({ number, text });
      page.cleanup();
    }
    if (!scanned.length) throw new Error("Bu PDF’de zaten aranabilir metin var. Metin tanıma yalnızca taranmış sayfalar içindir.");

    progress("Tanıma dosyaları yükleniyor");
    await runPdfOperation("prepareTextLayer");
    const results = [];
    let next = 0;
    let done = 0;
    const lane = async () => {
      const engine = await startEngine();
      // Another page can fail, or the visitor stop, while this engine still starts.
      if (ended || signal?.aborted) {
        void engine.terminate();
        throw stopped();
      }
      engines.push(engine);
      const canvas = document.createElement("canvas");
      canvases.push(canvas);
      let guess = 0;
      progress(`${done} / ${scanned.length} sayfa`);
      while (next < scanned.length) {
        check();
        const { number, text } = scanned[next];
        next += 1;
        const page = await pdf.getPage(number);
        const { words, turn, confidence, blank } = await readUpright(page, canvas, engine, guess, check);
        page.cleanup();
        if (confidence >= goodConfidence) guess = turn;
        const reliable = confidence >= leastConfidence ? words.filter(isReliable) : [];
        const added = reliable.filter(({ x0, y0, x1, y1 }) => !text.covers((x0 + x1) / 2, (y0 + y1) / 2));
        results.push({ number, words: added, blank: blank || !reliable.length, doubtful: reliable.length > 0 && confidence < doubtfulConfidence });
        done += 1;
        progress(`${done} / ${scanned.length} sayfa`);
      }
    };
    const aborted = new Promise((resolve, reject) => {
      onAbort = () => {
        stop();
        reject(stopped());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});
    const lanes = Array.from({ length: laneCount(scanned.length) }, lane);
    // A lane that ends with the engine must not report an error of its own later.
    for (const running of lanes) running.catch(() => {});
    await Promise.race([Promise.all(lanes), aborted]);

    results.sort((a, b) => a.number - b.number);
    if (!results.some(({ words }) => words.length)) throw new Error("Sayfalarda okunabilir metin bulunamadı. Daha net bir tarama deneyin.");
    progress("PDF hazırlanıyor");
    const pages = results.map(({ number, words }) => ({ pageNumber: number, words: words.map(({ confidence, ...word }) => word) }));
    const result = await runPdfOperation("addTextLayer", file, pages);
    check();
    const read = results.filter(({ words }) => words.length).length;
    const skipped = pdf.numPages - scanned.length;
    const [blank, doubtful] = ["blank", "doubtful"].map(key => results.filter(entry => entry[key]).map(({ number }) => number));
    const warnings = [`${read} sayfaya aranabilir metin eklendi. Sayfaların görünümü değişmedi.${skipped ? ` ${skipped} sayfada zaten metin olduğu için dokunulmadı.` : ""}`];
    if (doubtful.length) warnings.push(`Şu sayfalar zor okundu, bazı kelimeler eksik veya yanlış olabilir: ${pageList(doubtful)}.`);
    if (blank.length) warnings.push(`Şu sayfalarda okunabilir metin bulunamadı: ${pageList(blank)}.`);
    return { ...result, warnings };
  } finally {
    ended = true;
    signal?.removeEventListener("abort", onAbort);
    stop();
    for (const canvas of canvases) canvas.width = canvas.height = 0;
    await close().catch(() => {});
  }
}
