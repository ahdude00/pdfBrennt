// DOCX → PDF conversion core on top of reamkit. It has no browser dependencies: the caller
// supplies the bundled fonts through `loadFont`. Nothing is fetched from the network.
import { strFromU8, unzipSync } from "fflate";
import { docxReader, NO_FONT, parseTtf, Ream, WrongPasswordError } from "reamkit";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { udfFontFamilyKey } from "../udf-font-presets.js";
import { fallbackFamily, standInFor } from "./fonts.js";

export const maxWordFileBytes = 50 * 1024 * 1024;

const lossLabels = {
  charts: "grafik", images: "görsel", "images.jp2": "JPEG 2000 görsel", math: "denklem", shapes: "şekil", "shapes.smartArt": "SmartArt",
  tables: "tablo", "tables.nested": "iç içe tablo", headersFooters: "üstbilgi veya altbilgi", lists: "liste", hyperlinks: "bağlantı",
};
// Reported in other words, or cut by Word as well.
const quietLosses = new Set(["font", "fonts.embedding", "fonts.substitution", "text", "text box"]);

export class WordError extends Error {}

function open(bytes) {
  if (!bytes.length || bytes.length > maxWordFileBytes) throw new WordError("50 MB veya daha küçük, geçerli bir DOCX seçin.");
  let document;
  try {
    document = Ream.parse(bytes, { readers: [docxReader] });
  } catch (error) {
    if (error instanceof WrongPasswordError) throw new WordError("Belge şifreli. Word’de parolayı kaldırıp yeniden deneyin.", { cause: error });
    const legacy = bytes[0] === 0xd0 && bytes[1] === 0xcf;
    throw new WordError(legacy ? "Bu dosya eski Word (.doc) biçiminde. Word’de “Farklı Kaydet” ile .docx olarak kaydedin."
      : "Word belgesi okunamadı. Belgeyi Word’de açıp .docx olarak yeniden kaydetmeyi deneyin.", { cause: error });
  }
  return document;
}

export function inspectWord(bytes) {
  open(bytes);
}

// Visits every list of text runs in the document: body, tables, headers, notes and text boxes.
function eachRunList(value, visit, seen = new Set()) {
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value) || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value) && value.some(isRun)) visit(value);
  const children = value instanceof Map || value instanceof Set || Array.isArray(value) ? value.values() : Object.values(value);
  for (const child of children) eachRunList(child, visit, seen);
}

function isRun(value) {
  return Boolean(value) && typeof value.text === "string" && Boolean(value.properties) && typeof value.properties === "object";
}

// Word's comments are notes to the people who edit the document. They stay in the source.
function removeComments(flow) {
  const count = flow.comments?.size ?? 0;
  if (!count) return false;
  delete flow.comments;
  eachRunList(flow, runs => {
    for (let index = runs.length - 1; index >= 0; index -= 1) if (runs[index]?.commentRef !== undefined) runs.splice(index, 1);
  });
  return true;
}

// Sets the characters that some font in use lacks in the fallback font, each as a run of its own.
function useFallbackFont(flow, faces, fallback) {
  const cache = new Map();
  const missing = character => {
    if (!cache.has(character)) {
      const code = character.codePointAt(0);
      cache.set(character, fallback.glyphForCodepoint(code) !== 0 && faces.some(face => face.glyphForCodepoint(code) === 0));
    }
    return cache.get(character);
  };
  let changed = false;
  eachRunList(flow, runs => {
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index];
      if (!isRun(run) || run.field !== undefined) continue;
      const parts = [];
      for (const character of run.text) {
        const inFallback = missing(character);
        const last = parts.at(-1);
        if (last?.inFallback === inFallback) last.text += character;
        else parts.push({ inFallback, text: character });
      }
      if (!parts.some(part => part.inFallback)) continue;
      const fontFamily = { ascii: fallbackFamily, hAnsi: fallbackFamily, cs: fallbackFamily, eastAsia: fallbackFamily };
      runs.splice(index, 1, ...parts.map(({ inFallback, text }) => ({
        ...run, text, properties: inFallback ? { ...run.properties, fontFamily } : run.properties,
      })));
      changed = true;
    }
  });
  return changed;
}

// Answers the engine's font requests from the fonts the person added, then the bundled ones.
function fontSource(flow, customFonts, loadFont) {
  const substituted = new Map();
  const faces = new Map();
  const answer = (bytes, faceName) => {
    if (!faces.has(bytes)) faces.set(bytes, faceName);
    return { kind: "bytes", bytes, faceName, providerId: "bundled" };
  };
  return {
    substituted, faces,
    provider: {
      id: "bundled",
      async resolve({ family, script, bold, italic }) {
        if (script) return NO_FONT;
        const face = bold ? (italic ? "boldItalic" : "bold") : (italic ? "italic" : "regular");
        const custom = family && customFonts.get(udfFontFamilyKey(family))?.faces;
        // The engine draws a missing bold or italic face from the regular one.
        if (custom?.regular) return custom[face] ? answer(custom[face].bytes, family) : NO_FONT;
        // The engine ignores a named font that equals its default one, so the default is not the fallback font.
        const standIn = family ? standInFor(family, flow.fontTable?.get(family.trim().toLowerCase())?.family) : { family: "Liberation Sans", exact: true };
        if (!standIn) return NO_FONT;
        if (family) substituted.set(family, standIn);
        if (standIn.family === fallbackFamily && face !== "regular") return NO_FONT;
        return answer(await loadFont(standIn.family, face), standIn.family);
      },
    },
  };
}

function quoted(names) {
  return names.map(name => `“${name}”`).join(", ");
}

function fontWarnings(substituted, embeddedNames) {
  const used = [...substituted].filter(([name, { family }]) => family !== fallbackFamily && udfFontFamilyKey(name) !== udfFontFamilyKey(family)
    && embeddedNames.some(embedded => embedded.includes(family.replaceAll(" ", ""))));
  const list = exact => used.filter(([, standIn]) => standIn.exact === exact);
  const text = entries => [quoted(entries.map(([name]) => name)), [...new Set(entries.map(([, { family }]) => family))].join(", ")];
  const warnings = [];
  if (list(true).length) {
    const [names, families] = text(list(true));
    warnings.push(`${names} yerine harf genişlikleri aynı olan ${families} kullanıldı. Satır düzeni korunur, harf biçimleri biraz farklı görünebilir.`);
  }
  if (list(false).length) {
    const [names, families] = text(list(false));
    warnings.push(`${names} yerine ${families} kullanıldı. Harf genişlikleri farklı olduğu için satır ve sayfa sonları değişebilir. Aynı görünüm için bu yazı tipinin TTF dosyalarını ekleyin.`);
  }
  return warnings;
}

function lossWarnings(losses) {
  const warnings = [];
  for (const { feature, detail } of losses) {
    if (feature !== "text") continue;
    const characters = [...detail.matchAll(/U\+([0-9A-F]+)/gu)].map(([, code]) => String.fromCodePoint(parseInt(code, 16)));
    const more = / and \d+ more/u.test(detail) ? " ve başka karakterler" : "";
    if (characters.length) warnings.push(`Bu karakterler için yazı tipi bulunamadı, PDF’de kutu olarak görünür: ${characters.join(" ")}${more}. Bu karakterleri içeren TTF dosyasını ekleyip yeniden deneyin.`);
  }
  const features = new Set(losses.map(({ feature }) => feature).filter(feature => !quietLosses.has(feature)));
  if (features.size) {
    const labels = new Set([...features].map(feature => lossLabels[feature] ?? "diğer öğeler"));
    warnings.push(`Belgedeki bazı öğeler birebir aktarılamadı: ${[...labels].join(", ")}. Önizlemeyi kontrol edin.`);
  }
  return warnings;
}

// The engine keeps the text as it stands with every change accepted and does not say so.
function hasTrackedChanges(bytes) {
  const { "word/document.xml": body } = unzipSync(bytes, { filter: ({ name }) => name === "word/document.xml" });
  return Boolean(body) && /<w:(ins|del|moveFrom|moveTo) /u.test(strFromU8(body, true));
}

async function describePdf(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const fontNames = pdf.context.enumerateIndirectObjects()
    .map(([, object]) => (object instanceof PDFDict ? object.get(PDFName.of("FontName")) : undefined))
    .filter(name => name instanceof PDFName).map(name => name.decodeText());
  return { pageCount: pdf.getPageCount(), fontNames };
}

export async function convertWord(bytes, { customFonts = new Map(), loadFont }) {
  const document = open(bytes);
  const { flow } = document;
  const hadComments = removeComments(flow);
  const { provider, faces, substituted } = fontSource(flow, customFonts, loadFont);
  const options = {
    // Word's own rules for line breaking, line height and tab stops.
    layoutProfile: "word",
    fontProviders: [provider],
    fontFetch: () => Promise.reject(new Error("Fonts are not downloaded.")),
  };
  let result = await document.convertWithReport("pdf", options);
  if (result.losses.some(({ feature }) => feature === "text")) {
    const fallback = parseTtf(await loadFont(fallbackFamily, "regular"));
    const parsed = [...faces].filter(([, name]) => name !== fallbackFamily).map(([font]) => parseTtf(font));
    if (useFallbackFont(flow, parsed, fallback)) result = await document.convertWithReport("pdf", options);
  }
  const { pageCount, fontNames } = await describePdf(result.bytes);
  const warnings = [...lossWarnings(result.losses), ...fontWarnings(substituted, fontNames)];
  if (hadComments) warnings.push("Belgedeki yorumlar PDF’ye eklenmedi.");
  if (hasTrackedChanges(bytes)) warnings.push("Belgede izlenen değişiklikler var. PDF, değişiklikler kabul edilmiş haliyle hazırlandı.");
  return { bytes: result.bytes, mimeType: "application/pdf", pageCount, fileCount: 1, warnings };
}
