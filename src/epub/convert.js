// Turns a PDF into an EPUB. Reading the PDF happens on the page, in slices. Finding the layout
// and writing the book happen in the worker (engine.js).
import { getDocument, OPS, PasswordException, PermissionFlag } from "pdfjs-dist/legacy/build/pdf.mjs";
// This module also tells pdf.js where its worker is.
import { openPdfDocument } from "../pdf-preview.js";
import { runPdfOperation } from "../pdf-client.js";
import { extractOptions, extractPdf } from "./extract.js";
import { conversionError, makeBook, stopped, untilAborted } from "./job.js";
import { loadPart, notLoaded } from "./load.js";

const maxFileSize = 200 * 1024 * 1024;
// A page with less text than this has nothing to read in an e-book.
const leastText = 20;
// Long books are not read twice in full. The pages that are checked lie across the whole book.
const checkTime = 2500;

function assetUrl(directory) {
  return new URL(`${import.meta.env.BASE_URL}pdfjs/${directory}/`, document.baseURI).href;
}

// Like openPdfDocument, with the options that reading needs.
async function openForReading(source) {
  return getDocument({
    data: source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer()),
    cMapUrl: assetUrl("cmaps"),
    iccUrl: assetUrl("iccs"),
    standardFontDataUrl: assetUrl("standard_fonts"),
    wasmUrl: assetUrl("wasm"),
    ...extractOptions,
  });
}

// pdf.js reports a missing worker file like this.
const readerMissing = error => /fake worker|dynamically imported module|importing a module script|failed to fetch/i.test(error?.message);

function openError(error) {
  if (readerMissing(error)) return new Error(notLoaded, { cause: error });
  return new Error(error instanceof PasswordException
    ? "Şifreli PDF açılamadı. Önce PDF’nin kilidini açın."
    : "PDF açılamadı. Geçerli ve okunabilir bir PDF seçin.", { cause: error });
}

// Titles that a program wrote by itself, such as "Microsoft Word - rapor.docx", are no book titles.
function bookTitle(value) {
  const title = String(value ?? "").replace(/\s+/gu, " ").trim();
  const automatic = /^(microsoft (word|powerpoint|excel) - |untitled|adsız|isimsiz|başlıksız|(slayt|sayfa|belge|document)\s*\d*$)/iu.test(title)
    || /\.(docx?|pptx?|xlsx?|pdf|odt|rtf|tex|dvi|indd|qxd|udf|cdr|ai)$/iu.test(title);
  return automatic ? "" : title;
}

// The same for the name of a computer account.
function bookAuthor(value) {
  const author = String(value ?? "").replace(/\s+/gu, " ").trim();
  return /^(user|users?-?pc|pc|admin|administrator|yönetici|unknown|anonymous|(windows|microsoft office|office) (user|kullanıcısı)|python-docx|openpyxl)$/iu.test(author) ? "" : author;
}

// The middle first, then the middle of each half, and so on.
function spreadPages(count) {
  const step = Math.max(1, 2 ** Math.floor(Math.log2(count)));
  const pages = [];
  const seen = new Set();
  for (let gap = step; gap >= 1; gap /= 2) {
    for (let number = gap; number <= count; number += gap) {
      if (!seen.has(number)) pages.push(number);
      seen.add(number);
    }
  }
  return pages;
}

export async function inspectForEpub(file) {
  if (file.size > maxFileSize) throw new Error("Dosya çok büyük. En çok 200 MB’lık bir PDF seçin. Büyük belgeleri “PDF Ayır” ile bölebilirsiniz.");
  const { pdf, close } = await openPdfDocument(file).catch(error => {
    throw readerMissing(error.cause) ? new Error(notLoaded, { cause: error }) : error;
  });
  try {
    const permissions = await pdf.getPermissions().catch(() => null);
    if (permissions && !new Set(permissions).has(PermissionFlag.COPY)) {
      throw new Error("Bu PDF metin kopyalamaya kapalı kaydedilmiş. Önce PDF’nin kilidini açın.");
    }
    const { info, metadata } = await pdf.getMetadata().catch(() => ({}));
    const creator = metadata?.get("dc:creator");
    const deadline = performance.now() + checkTime;
    let checked = 0;
    let withoutText = 0;
    for (const number of spreadPages(pdf.numPages)) {
      try {
        const page = await pdf.getPage(number);
        const { items } = await page.getTextContent();
        page.cleanup();
        checked += 1;
        let length = 0;
        for (const { str } of items) length += str?.trim().length ?? 0;
        if (length < leastText) withoutText += 1;
      } catch {
        // A damaged page is named in the report. It does not keep the others from being converted.
      }
      if (performance.now() > deadline) break;
    }
    return {
      pages: pdf.numPages,
      title: bookTitle(info?.Title) || bookTitle(metadata?.get("dc:title")),
      author: bookAuthor(info?.Author) || bookAuthor(Array.isArray(creator) ? creator.join(", ") : creator),
      // A cover or a few pictures that fill a page are no reason to offer text recognition.
      scan: { likely: withoutText > Math.max(checked * 0.1, checked > 10 ? 2 : 0), whole: checked > 0 && withoutText === checked },
    };
  } finally {
    await close().catch(() => {});
  }
}

// Reads a PDF and hands it to the worker. `write` holds what the worker needs beside the mode, and
// `writing` is the status line meanwhile. Returns { result, pageCount, warnings }.
export async function convertPdf(file, { mode, title = "", author = "", recognize = false, progress: show = () => {}, signal, write = {}, writing }) {
  const wait = untilAborted(signal);
  // Work that is still ending after a stop must not write over the next status line.
  const progress = text => { if (!signal?.aborted) show(text); };
  const warnings = [];
  try {
    let source = file;
    if (recognize) {
      const { recognizePdf } = await wait.race(loadPart(import("../ocr/recognize.js")));
      const recognized = await recognizePdf(file, { progress: text => progress(`Yazılar tanınıyor · ${text}`), signal });
      source = recognized.bytes;
      // The first line describes the searchable PDF, which nobody sees here.
      warnings.push("Taranmış sayfalardaki yazılar tanındı. Özel adları ve sayıları asıl belgeyle karşılaştırın.", ...recognized.warnings.slice(1));
    }

    progress("PDF açılıyor");
    const task = await openForReading(source);
    source = null;
    let model;
    try {
      const pdf = await wait.race(task.promise.catch(error => { throw openError(error); }));
      const read = (done, total = pdf.numPages) => progress(`${done} / ${total} sayfa okundu`);
      model = await wait.race(extractPdf(pdf, { OPS, progress: read, signal })).catch(error => { throw conversionError(error); });
    } finally {
      // Closing the document also ends whatever is still being read.
      await task.destroy().catch(() => {});
    }

    progress("Sayfa düzeni inceleniyor");
    const pageCount = model.pages.length;
    // A damaged page can still hold something. Only a book of nothing but empty damaged pages is refused.
    if (model.warnings.some(({ code }) => code === "page") && model.pages.every(({ items }) => !items.length)) throw conversionError(new Error("No page could be read."));
    const fallback = file.name.replace(/\.pdf$/i, "");
    const result = await makeBook({ ...model, title: title.trim() || fallback, author: author.trim() }, { mode, now: Date.now(), ...write }, {
      run: (...args) => runPdfOperation("epub", ...args),
      signal,
      sent: () => progress(writing),
    });
    return { result, pageCount, warnings };
  } catch (error) {
    throw signal?.aborted ? stopped() : error;
  } finally {
    wait.end();
  }
}

export async function convertPdfToEpub(file, { mode = "flow", ...options } = {}) {
  const writing = mode === "flow" ? "Başlıklar, paragraflar ve görseller sıralanıyor" : "Sayfalar yazılıyor";
  const { result: { bytes, preview, report }, pageCount, warnings } = await convertPdf(file, { mode, ...options, writing });
  return { name: `${file.name.replace(/\.pdf$/i, "") || "kitap"}.epub`, bytes, type: "application/epub+zip", pageCount, mode, warnings, report, preview };
}
