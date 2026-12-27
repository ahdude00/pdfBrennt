// Makes an EPUB from what extract.js read. It runs in a worker of its own, which src/pdf-worker.js
// starts for each book and ends when the book is finished or the visitor stops.
import { formatRange } from "../page-ranges.js";
import { buildBook } from "./layout/index.js";
import { drawingsToPaint, writeFlowEpub } from "./flow.js";
import { writeFixedEpub } from "./fixed.js";
import { previewFixed, previewFlow } from "./preview.js";

const previewBlocks = 120;
const previewPages = 6;
let model;
// Only for a Kindle book: the finished layout, its drawings, and what the page made of them.
let kindle;

// A book arrives in portions, because one large message would hold up the page.
const steps = {
  start(rest) {
    model = { ...rest, pages: [], images: new Map() };
    return {};
  },
  add({ pages = [], images = [] }) {
    model.pages.push(...pages);
    for (const [name, image] of images) model.images.set(name, image);
    return {};
  },
  layout() {
    const book = buildBook(model);
    kindle = { book, drawings: drawingsToPaint(model, book), painted: new Map(), failed: [] };
    return { drawings: kindle.drawings.map(({ width, height }) => ({ width, height })) };
  },
  drawing(index) {
    return { svg: kindle.drawings[index].svg };
  },
  painted({ index, picture }) {
    const { key, page } = kindle.drawings[index];
    if (picture) kindle.painted.set(key, picture);
    else kindle.failed.push({ kind: "unpainted", page });
    kindle.drawings[index] = null;
    return {};
  },
  finish(options) {
    try {
      return write(options);
    } finally {
      model = kindle = null;
    }
  },
  cancel() {
    model = kindle = null;
    return {};
  },
};

function write({ mode, now }) {
  if (mode === "fixed") {
    const { bytes, warnings } = writeFixedEpub(model, { now });
    return { bytes, preview: previewFixed(model, { limit: previewPages }), report: describeFixed(model, warnings) };
  }
  const book = kindle?.book ?? buildBook(model);
  const variant = kindle ? { kindle: true, painted: kindle.painted } : {};
  if (kindle) book.report.uncertain.push(...kindle.failed);
  return {
    bytes: writeFlowEpub(model, book, { now, ...variant }),
    preview: previewFlow(model, book, { limit: previewBlocks, ...variant }),
    report: describeFlow(model, book.report),
  };
}

export function epubStep(name, data) {
  return steps[name](data);
}

// Tests load this file outside a worker, and src/pdf-worker.js may load it among its own messages.
globalThis.addEventListener?.("message", ({ data: { step, data } }) => {
  if (!step) return;
  try {
    const result = epubStep(step, data);
    globalThis.postMessage({ result }, result.bytes ? [result.bytes.buffer] : []);
  } catch (error) {
    globalThis.postMessage({ error: `${error?.name}: ${error?.message}` });
  }
});

const number = value => value.toLocaleString("tr");
const allPages = pages => String(formatRange([...new Set(pages)].filter(Boolean).sort((a, b) => a - b)));
const pageRange = pages => {
  const ranges = allPages(pages).split(", ");
  return ranges.length > 14 ? `${ranges.slice(0, 14).join(", ")} ve diğerleri` : ranges.join(", ");
};

// Why a page deserves a look. The order is the order on the screen.
const reasons = {
  page: "Sayfa PDF’de hasarlı, kitapta boş veya eksik olabilir.",
  missing: "Bazı kelimeler kitaba yerleştirilemedi.",
  image: "Bir resim okunamadı.",
  picture: "Bir resim kitaba yerleştirilemedi.",
  scan: "Sayfada seçilebilir metin yok, içeriği resim olarak kondu.",
  ocr: "Metin bir taramadan tanınmış. Harf hataları olabilir, sayfadaki resim ve imzalar kitaba geçmez.",
  photo: "Sayfa bir tarama. Görüntüsü korunur, tanınan yazı görünmez metin olarak eklenir.",
  form: "Forma yazılmış bilgiler PDF’de çizilmemiş, kitapta eksik olabilir.",
  font: "Bazı harflerin karşılığı PDF’de yok, metin eksik veya yanlış olabilir.",
  order: "Metnin sırası tam anlaşılamadı.",
  table: "Tablo tam anlaşılamadı.",
  strike: "Üstü çizili yazı olabilir, çizgi kitaba geçmemiş olabilir. PDF ile karşılaştırın.",
  drawing: "Bir çizim sayfa sonunda kesiliyor, kitapta parçalı duruyor.",
  unpainted: "Bir çizim resme çevrilemedi, kitapta yalnızca yazısı var.",
  formula: "Formüller tam aktarılamamış olabilir.",
  rotated: "Yan veya eğik duran yazı var.",
  other: "Yazı tipi, renk veya desen PDF’dekinden farklı görünebilir. Bu sayfaları PDF ile karşılaştırın.",
};

function grouped(entries) {
  const pages = new Map();
  for (const { kind, page } of entries) {
    const key = Object.hasOwn(reasons, kind) ? kind : "other";
    pages.set(key, [...(pages.get(key) ?? []), page]);
  }
  return Object.keys(reasons).filter(kind => pages.has(kind))
    .map(kind => ({ kind, text: reasons[kind], pages: pageRange(pages.get(kind)), all: allPages(pages.get(kind)) }));
}

// Lists that were cut short above stand in full among the details.
const longChecks = checks => ({
  title: "Göz atılacak sayfaların tamamı",
  lines: checks.filter(({ pages, all }) => pages !== all).map(({ text, all }) => `${text} Sayfa ${all}`),
});

const warned = warnings => warnings.map(({ code, page }) => ({ kind: code, page }));

// The report for the visitor: `kept` are label and value, `checks` the pages worth a look,
// `removed` what was left out on purpose, `details` longer lists.
export function describeFlow(model, { words, images, removed, drawings, tables, uncertain }) {
  const share = (placed, source) => placed >= source ? number(source) : `${number(placed)} / ${number(source)}`;
  const heads = removed.heads ?? [];
  const checks = grouped([...uncertain, ...warned(model.warnings),
    ...words.missing.map(({ page }) => ({ kind: "missing", page })), ...(images.missing ?? []).map(({ page }) => ({ kind: "picture", page }))]);
  const taken = [
    heads.length && `yinelenen ${number(heads.length)} üstbilgi veya altbilgi`,
    removed.pageNumbers && `${number(removed.pageNumbers)} sayfanın numarası`,
    // The picture of a scanned page gives way to its text.
    images.omitted && `${number(images.omitted)} sayfanın tarama görüntüsü`,
  ].filter(Boolean);
  return {
    kept: [
      ["Sayfa", number(model.pages.length)],
      ["Kelime", share(words.placed, words.source - (words.removed ?? 0))],
      ["Resim", share(images.placed, images.source - (images.omitted ?? 0))],
      ["Tablo", number(tables)],
      ["Çizim", number(drawings)],
    ].filter(([, value]) => value !== "0"),
    checks,
    removed: taken.length ? `Metnin arasına girmesin diye çıkarılanlar: ${taken.join(", ")}.` : "",
    details: [
      longChecks(checks),
      { title: "Yerleştirilemeyen kelimeler", lines: listed(words.missing.map(({ page, text }) => `Sayfa ${page}: ${text}`)) },
      { title: "Çıkarılan üstbilgi ve altbilgiler", lines: listed(heads.map(({ text, pages }) => `${text} · sayfa ${pageRange(pages)}`)) },
    ].filter(({ lines }) => lines.length),
    scanned: uncertain.filter(({ kind }) => kind === "scan").length,
  };
}

function listed(lines, limit = 40) {
  return lines.length > limit ? [...lines.slice(0, limit), `ve ${number(lines.length - limit)} satır daha`] : lines;
}

export function describeFixed(model, warnings) {
  const kinds = model.pages.map(({ number: page, items }) => {
    const texts = items.filter(item => item.type === "text" && item.text.trim());
    if (!items.some(item => item.type === "image") || texts.some(item => !item.invisible)) return null;
    return { kind: texts.length ? "photo" : "scan", page };
  }).filter(Boolean);
  const images = new Set(model.pages.flatMap(({ items }) => items.filter(item => item.type === "image").map(({ name }) => name))).size;
  const checks = grouped([...kinds, ...warned([...model.warnings, ...warnings])]);
  return {
    kept: [["Sayfa", number(model.pages.length)], ["Resim", number(images)]].filter(([, value]) => value !== "0"),
    checks,
    removed: "",
    details: [longChecks(checks)].filter(({ lines }) => lines.length),
    scanned: kinds.filter(({ kind }) => kind === "scan").length,
  };
}
