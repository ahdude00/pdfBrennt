// Turns a PDF into an EPUB. Reading the PDF happens on the page, in slices. Finding the layout
// and writing the book happen in the worker (engine.js).
import { getDocument, OPS, PasswordException, PermissionFlag } from "pdfjs-dist/legacy/build/pdf.mjs";
// This module also tells pdf.js where its worker is.
import { openPdfDocument } from "../pdf-preview.js";
import { runPdfOperation } from "../pdf-client.js";
import { extractOptions, extractPdf } from "./extract.js";

const maxFileSize = 200 * 1024 * 1024;
// A page with less text than this has nothing to read in an e-book.
const leastText = 20;
// Long books are not read twice in full. The pages that are checked lie across the whole book.
const checkTime = 2500;
// What goes to the worker at once, so that copying it does not hold up the page.
const pagesPerStep = 8;
const bytesPerStep = 8 * 1024 * 1024;

const stopped = () => new Error("Dönüştürme durduruldu.");
const tooLarge = "Bu PDF, cihazın belleği için çok büyük. “PDF Ayır” ile bölüp parçaları ayrı ayrı dönüştürebilirsiniz.";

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

function openError(error) {
  return new Error(error instanceof PasswordException
    ? "Şifreli PDF açılamadı. Önce PDF’nin kilidini açın."
    : "PDF açılamadı. Geçerli ve okunabilir bir PDF seçin.", { cause: error });
}

// What went wrong inside is no message for the visitor.
function conversionError(cause) {
  const memory = /out of memory|allocation|invalid (typed )?(array|string) (buffer )?length|DataCloneError/i.test(`${cause?.name} ${cause?.message}`);
  return new Error(memory ? tooLarge
    : "Bu PDF e-kitaba çevrilemedi. Diğer okuma seçeneğini deneyin. Yine olmazsa PDF’yi oluşturan programda yeniden kaydedin.", { cause });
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
  const { pdf, close } = await openPdfDocument(file);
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

// Ends the wait when the visitor stops. The work itself ends in the `finally` blocks.
function untilAborted(signal) {
  let onAbort;
  const aborted = new Promise((resolve, reject) => {
    onAbort = () => reject(stopped());
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  return {
    race: promise => {
      promise.catch(() => {});
      return Promise.race([promise, aborted]);
    },
    end: () => signal?.removeEventListener("abort", onAbort),
  };
}

let nextJob = 0;

// Sends the pages and pictures in portions and frees each portion on the page.
async function sendModel(step, model) {
  const { pages, images, ...rest } = model;
  await step("start", rest);
  while (pages.length) await step("add", { pages: pages.splice(0, pagesPerStep) });
  let portion = new Map();
  let size = 0;
  for (const [name, image] of images) {
    portion.set(name, image);
    images.delete(name);
    size += image.bytes.length;
    if (size < bytesPerStep) continue;
    await step("add", { images: portion });
    portion = new Map();
    size = 0;
  }
  if (portion.size) await step("add", { images: portion });
}

export async function convertPdfToEpub(file, { mode = "flow", title = "", author = "", recognize = false, progress: show = () => {}, signal } = {}) {
  const wait = untilAborted(signal);
  // Work that is still ending after a stop must not write over the next status line.
  const progress = text => { if (!signal?.aborted) show(text); };
  const warnings = [];
  const job = ++nextJob;
  let started = false;
  const step = (name, data) => {
    started = true;
    return wait.race(runPdfOperation("epub", name, job, data)).catch(error => { throw conversionError(error); });
  };
  try {
    let source = file;
    if (recognize) {
      const { recognizePdf } = await wait.race(import("../ocr/recognize.js"));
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
    await sendModel(step, { ...model, title: title.trim() || fallback, author: author.trim() });
    progress(mode === "flow" ? "Başlıklar, paragraflar ve görseller sıralanıyor" : "Sayfalar yazılıyor");
    const { bytes, preview, report } = await step("finish", { mode, now: Date.now() });
    started = false;
    return { name: `${fallback || "kitap"}.epub`, bytes, type: "application/epub+zip", pageCount, mode, warnings, report, preview };
  } catch (error) {
    throw signal?.aborted ? stopped() : error;
  } finally {
    wait.end();
    if (started) void runPdfOperation("epub", "cancel", job).catch(() => {});
  }
}
