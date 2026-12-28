// Word, Excel and PowerPoint files → Markdown. The engine leaves out what a printed page would not
// show; that is read from the file here. No browser dependencies.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { docxReader, Ream, xlsxReader } from "reamkit";
import { pptxReader } from "../../node_modules/reamkit/dist/esm/pptx/pptx-reader.js";
import { openDocument, OfficeError } from "../office/shared.js";
import { parseXml } from "../udf/xml.js";
import { decodeXml, missingTexts, paragraphsOf } from "./completeness.js";
import { writeWorkbook } from "./excel.js";
import { flowWriter } from "./flow.js";
import { inline, joinBlocks, pictureShelf, preface } from "./write.js";

const formats = {
  word: { names: { format: "DOCX", extension: ".docx", program: "Word’de", legacyExtension: ".doc" }, readers: [docxReader], kind: "Word belgesi", write: writeWord },
  excel: { names: { format: "XLSX", extension: ".xlsx", program: "Excel’de", legacyExtension: ".xls" }, readers: [xlsxReader], kind: "Excel çalışma kitabı", write: writeExcel },
  powerpoint: { names: { format: "PPTX", extension: ".pptx", program: "PowerPoint’te", legacyExtension: ".ppt" }, readers: [pptxReader], kind: "PowerPoint sunumu", write: writeSlides },
};

const plain = text => inline([{ text }]);
const uniqueTexts = lists => [...new Set(lists.flat())];

// The targets of the relations of a part: [{ type, path }].
function relationsOf(parts, path) {
  const at = path.lastIndexOf("/") + 1;
  const xml = parts[`${path.slice(0, at)}_rels/${path.slice(at)}.rels`];
  if (!xml) return [];
  try {
    return parseXml(strFromU8(xml), message => { throw new Error(message); }).children
      .filter(({ attributes }) => attributes.TargetMode !== "External" && attributes.Target)
      .map(({ attributes }) => ({ id: attributes.Id, type: attributes.Type.split("/").at(-1), path: decodeURIComponent(new URL(attributes.Target, `file:///${path}`).pathname.slice(1)) }));
  } catch {
    return [];
  }
}

const alternatives = xml => [...xml.matchAll(/<(?:wp:docPr|p:cNvPr|pic:cNvPr)\b[^>]*\bdescr="([^"]+)"/g)].map(([, text]) => decodeXml(text).replace(/\s+/g, " ").trim());

// --- Word ---

function writeWord(document, parts, { extras, pictures }) {
  const { flow } = document;
  const writer = flowWriter(flow, { pictures, extras });
  const out = writer.blocks(flow.body);
  const body = parts["word/document.xml"] ? strFromU8(parts["word/document.xml"]) : "";

  const heads = uniqueTexts([[...(flow.headersFooters?.values() ?? [])].map(elements => writer.oneLine(elements)).filter(Boolean)]);
  const deleted = [];
  for (const [, inner] of body.matchAll(/<w:(?:del|moveFrom)\s[^>]*>([^]*?)<\/w:(?:del|moveFrom)>/g)) {
    const text = [...inner.matchAll(/<w:(?:delText|t)(?:\s[^>]*)?>([^<]*)</g)].map(([, part]) => decodeXml(part)).join("");
    if (text.trim()) deleted.push(text.replace(/\s+/g, " ").trim());
  }
  if (heads.length) out.push("## Üstbilgi ve altbilgi", ...heads.map(text => ({ list: `- ${text}` })));
  if (extras && deleted.length) out.push("## Silinmiş metin (izlenen değişiklikler)", ...deleted.map(text => ({ list: `- ~~${plain(text)}~~` })));
  out.push(...writer.noteBlocks());

  const warnings = [];
  const tracked = /<w:(ins|del|moveFrom|moveTo) /u.test(body);
  if (tracked) warnings.push(`Belgede izlenen değişiklikler var. Metin, değişiklikler kabul edilmiş haliyle yazıldı${extras && deleted.length ? ", silinen yazılar ayrı bölümde" : ""}.`);
  if (!extras && writer.counts.hidden) warnings.push("Belgedeki gizli yazılar eklenmedi.");
  if (!extras && flow.comments?.size) warnings.push(`${flow.comments.size} yorum eklenmedi.`);

  // Deleted and hidden text and comments are missing on purpose when they were not wanted.
  const cleaned = body.replace(/<w:(del|moveFrom)\s[^>]*>[^]*?<\/w:\1>/g, "").replace(extras ? /(?!)/ : /<w:r\b(?:(?!<\/w:r>)[^])*<w:vanish\b(?:(?!<\/w:r>)[^])*<\/w:r>/g, "");
  const others = Object.keys(parts).filter(name => (extras ? /^word\/(header|footer|footnotes|endnotes|comments)\d*\.xml$/ : /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/).test(name)).map(name => strFromU8(parts[name]));
  const drawn = Object.keys(parts).filter(name => /^word\/diagrams\/data\d*\.xml$/.test(name)).map(name => strFromU8(parts[name]));
  const texts = uniqueTexts([paragraphsOf(cleaned, "w"), alternatives(cleaned), ...others.map(xml => paragraphsOf(xml, "w")), ...drawn.map(xml => paragraphsOf(xml, "a"))]);
  return { blocks: out, warnings, texts, counts: writer.counts, details: [] };
}

// --- PowerPoint ---

// The text of the notes under a slide, without the picture of the slide and its number.
function notesText(xml) {
  const shapes = [...xml.matchAll(/<p:sp\b[^]*?<\/p:sp>/g)].map(([shape]) => shape).filter(shape => !/<p:ph\b[^>]*\btype="(sldNum|sldImg|dt|hdr|ftr)"/.test(shape));
  return shapes.flatMap(shape => paragraphsOf(shape, "a"));
}

function commentsText(xml) {
  const old = [...xml.matchAll(/<p:cm\b[^]*?<p:text>([^<]*)<\/p:text>/g)].map(([, text]) => decodeXml(text).trim());
  return old.length ? old : paragraphsOf(xml, "a");
}

const hiddenMark = /(<p:sld\b[^>]*?)\sshow\s*=\s*["'](?:0|false)["']/;

function slidesOf(parts) {
  const root = "ppt/presentation.xml";
  const relations = new Map(relationsOf(parts, root).map(({ id, path }) => [id, path]));
  const xml = parts[root] ? strFromU8(parts[root]) : "";
  return [...xml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map(([, id]) => relations.get(id)).filter(path => parts[path]);
}

// The engine skips hidden slides. With the mark taken out it reads them like the others.
function showHiddenSlides(bytes) {
  const parts = unzipSync(bytes);
  for (const path of slidesOf(parts)) {
    const xml = strFromU8(parts[path]);
    if (hiddenMark.test(xml)) parts[path] = strToU8(xml.replace(hiddenMark, "$1"));
  }
  return zipSync(parts, { level: 0 });
}

function writeSlides(document, parts, { extras, pictures }) {
  const { flow } = document;
  const writer = flowWriter(flow, { pictures, extras });
  const every = slidesOf(parts);
  const isHidden = path => hiddenMark.test(strFromU8(parts[path]));
  const paths = every.filter(path => extras || !isHidden(path));
  if (!paths.length) throw new OfficeError(every.length ? "Sunumdaki bütün slaytlar gizli." : "Sunumda slayt yok.");
  // Each slide begins with an empty paragraph that carries its title.
  const slides = [];
  for (const element of flow.body) {
    if (element.kind === "paragraph" && element.paragraph.outlineEntries) slides.push({ title: element.paragraph.outlineEntries[0]?.title ?? "", elements: [] });
    else slides.at(-1)?.elements.push(element);
  }
  const out = [];
  const texts = [];
  let notes = 0;
  slides.forEach(({ title, elements }, index) => {
    const path = paths[index];
    const named = title && !/^Slide \d+$/.test(title) ? plain(title.replace(/\s+/g, " ").trim()) : "";
    const blocks = writer.blocks(elements);
    const at = blocks.findIndex(block => typeof block === "string" && block.replace(/\*\*/g, "").replace(/\s+/g, " ") === named);
    if (named && at >= 0) blocks.splice(at, 1);
    const number = path ? every.indexOf(path) + 1 : index + 1;
    out.push(`## Slayt ${number}${named ? `: ${named}` : ""}${path && isHidden(path) ? " (gizli)" : ""}`, ...blocks);
    if (!path) return;
    texts.push(paragraphsOf(strFromU8(parts[path]), "a"), alternatives(strFromU8(parts[path])));
    for (const { type, path: target } of relationsOf(parts, path)) {
      if (!parts[target]) continue;
      const xml = strFromU8(parts[target]);
      if (type === "notesSlide") {
        const lines = notesText(xml);
        if (lines.length) notes += 1;
        if (lines.length && extras) out.push("### Konuşmacı notları", ...lines.map(plain));
      } else if (type === "comments" && extras) {
        const lines = commentsText(xml).filter(Boolean);
        if (lines.length) out.push("### Yorumlar", ...lines.map(text => ({ list: `- ${plain(text)}` })));
      } else if (type === "diagramData") texts.push(paragraphsOf(xml, "a"));
    }
  });
  const warnings = [];
  const hidden = every.length - paths.length;
  if (hidden) warnings.push(`${hidden} gizli slayt eklenmedi.`);
  if (notes && !extras) warnings.push(`${notes} slaydın konuşmacı notu eklenmedi.`);
  return { blocks: out, warnings, texts: uniqueTexts(texts), counts: writer.counts, details: [["slayt_sayısı", slides.length]] };
}

// --- Excel ---

function writeExcel(document, parts, options) {
  const { sheet: workbook } = document;
  if (!workbook) throw new Error("Not a workbook.");
  const relations = new Map(relationsOf(parts, "xl/workbook.xml").map(({ id, path }) => [id, path]));
  const xml = parts["xl/workbook.xml"] ? strFromU8(parts["xl/workbook.xml"]) : "";
  const sheets = new Map();
  for (const [tag] of xml.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const [name, id] = [/\bname="([^"]*)"/.exec(tag)?.[1], /\br:id="([^"]*)"/.exec(tag)?.[1]];
    const path = relations.get(id);
    if (name !== undefined && parts[path]) sheets.set(decodeXml(name), strFromU8(parts[path]));
  }
  const result = writeWorkbook(workbook, sheets, options);
  // Texts of hidden places are missing on purpose when they were not wanted.
  const texts = options.extras ? uniqueTexts([workbook.sheets.flatMap(({ grid }) => grid.cells.filter(({ type }) => type === "s").map(({ rawValue }) => (workbook.sharedStrings[Number(rawValue)] ?? "").replace(/\s+/g, " ").trim()))]) : [];
  return { ...result, texts };
}

// --- All ---

/**
 * kind: "word", "excel" or "powerpoint". folder: where pictures go beside the Markdown file, or null
 * to leave them out. extras: whether notes, comments, formulas and hidden parts are written. exact:
 * whether rounded numbers of Excel also show their full value.
 * Returns { markdown, files: Map of path → bytes, warnings, missing }.
 */
export function officeToMarkdown(bytes, { kind, name, folder = null, extras = true, exact = false }) {
  const { names, readers, kind: label, write } = formats[kind];
  const document = openDocument(bytes, input => {
    const packed = input[0] === 0x50 && input[1] === 0x4b;
    return Ream.parse(kind === "powerpoint" && extras && packed ? showHiddenSlides(input) : input, { readers });
  }, names);
  const parts = unzipSync(bytes, { filter: ({ name: path }) => /\.(xml|rels)$/i.test(path) });
  const pictures = pictureShelf(folder);
  const { blocks, warnings, texts, counts, details } = write(document, parts, { extras, exact, pictures });
  let markdown = joinBlocks(blocks);
  const missing = missingTexts(markdown, texts);
  // Text the engine did not place is still text of the document. It goes to the end.
  if (missing.length) markdown = joinBlocks([markdown, "## Yeri belirlenemeyen metin", ...missing.map(text => ({ list: `- ${plain(text)}` }))]);
  if (missing.length) warnings.push(`${missing.length} metin parçasının belgedeki yeri belirlenemedi. Bunlar dosyanın sonuna “Yeri belirlenemeyen metin” başlığıyla eklendi.`);
  if (pictures.count) warnings.push(`${pictures.count} resim var. ${folder ? "Resimler ayrı dosya olarak eklendi, içlerindeki yazılar metne geçmez." : "Metinde yalnızca yerleri belirtildi, içlerindeki yazılar metne geçmez."}`);
  if (counts.unreadPictures && folder) warnings.push(`${counts.unreadPictures} resim, desteklenmeyen bir biçimde olduğu için dosya olarak eklenemedi.`);
  if (!markdown.trim()) throw new OfficeError("Dosyada aktarılacak metin bulunamadı.");
  return { markdown: `${preface({ name, kind: label, details })}\n\n${markdown}\n`, files: pictures.files, warnings, missing };
}
