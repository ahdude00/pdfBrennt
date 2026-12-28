// The page's side of Markdown: takes Word, Excel, PowerPoint and PDF files one after another and
// puts the results into one file or a ZIP. Nothing leaves the device.
import { strToU8, zipSync } from "fflate";
import { failed, stopped, untilAborted } from "../epub/job.js";
import { loadPart } from "../epub/load.js";
import { runPdfOperation } from "../pdf-client.js";

export const markdownKinds = { DOCX: "word", XLSX: "excel", PPTX: "powerpoint", PDF: "pdf" };

const pdfFailed = "Bu PDF Markdown’a çevrilemedi. PDF’yi oluşturan programda yeniden kaydedip deneyin.";

// The e-book tool names the pages that deserve a look. These reasons speak of a book there.
const reasons = {
  page: "Sayfa PDF’de hasarlı, metni boş veya eksik olabilir.",
  missing: "Bazı kelimelerin yeri belirlenemedi. Dosyanın sonunda sayfa numarasıyla duruyorlar.",
  picture: "Bir resmin yeri belirlenemedi.",
  scan: "Sayfada seçilebilir metin yok, yalnızca resmi var.",
  ocr: "Metin bir taramadan tanınmış, harf ve rakam hataları olabilir.",
  form: "Forma yazılmış bilgiler PDF’de çizilmemiş, metinde eksik olabilir.",
  strike: "Üstü çizili yazı olabilir ve metinde belli olmayabilir.",
  drawing: "Bir çizim sayfa sonunda kesiliyor, yazıları parçalı durabilir.",
};
// Fonts, colours and patterns do not reach the Markdown.
const unimportant = new Set(["other"]);

async function pdfToMarkdown({ file, scan }, options, { progress, signal }) {
  const { convertPdf } = await loadPart(import("../epub/convert.js"));
  const recognize = Boolean(scan?.likely);
  const { result, warnings } = await convertPdf(file, { mode: "markdown", recognize, progress, signal, write: options, writing: "Metin sıralanıyor" })
    .catch(error => { throw error.message === failed ? new Error(pdfFailed, { cause: error }) : error; });
  const { markdown, files, report, pictures, drawings, hasText } = result;
  if (!hasText) throw new Error("Bu PDF’de okunabilir metin bulunamadı.");
  if (pictures) warnings.push(`${pictures} resim var. ${options.folder ? "Resimler ayrı dosya olarak eklendi, içlerindeki yazılar metne geçmez." : "Metinde yalnızca yerleri belirtildi, içlerindeki yazılar metne geçmez."}`);
  if (drawings) warnings.push(`${drawings} çizim veya formül yalnızca içindeki yazılarla aktarıldı.`);
  return { markdown, files, warnings, checks: report.checks.filter(({ kind }) => !unimportant.has(kind)).map(({ kind, text, pages }) => ({ text: reasons[kind] ?? text, pages })) };
}

async function officeToMarkdown({ file, format }, options) {
  const result = await runPdfOperation("officeToMarkdown", file, { ...options, kind: markdownKinds[format] });
  return { ...result, checks: [] };
}

// Names for the files of the output. Spaces and brackets would end the address of a picture.
function outputNames(files) {
  const used = new Set();
  return files.map(({ name }) => {
    const base = name.replace(/\.[^.]+$/, "").replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").replace(/[. ]+$/u, "") || "belge";
    let own = base;
    for (let copy = 2; used.has(own.toLowerCase()); copy += 1) own = `${base}-${copy}`;
    used.add(own.toLowerCase());
    return { base: own, folder: `${own.replace(/[\s()[\]#%&]+/g, "-")}-resimler` };
  });
}

// Marks of notes are only different within one document.
const withOwnNotes = (markdown, index) => markdown.replace(/\[\^(?=[\p{L}\d]+\])/gu, `[^b${index + 1}-`);

/**
 * files: [{ file, name, format, scan }]. extras: notes, comments, formulas and hidden parts. images:
 * pictures as files. exact: full values beside rounded numbers. merged: one text for all files.
 * Returns { bytes, mimeType, extension, fileCount, documents: [{ name, markdown, warnings, checks }] }.
 */
export async function convertToMarkdown(files, { extras = true, images = true, exact = false, merged = false, progress = () => {}, signal } = {}) {
  const wait = untilAborted(signal);
  const names = outputNames(files);
  const documents = [];
  const pictures = {};
  try {
    for (const [index, attachment] of files.entries()) {
      const place = files.length > 1 ? `${index + 1} / ${files.length} belge` : "";
      const show = text => { if (!signal?.aborted) progress([place, text].filter(Boolean).join(" · ")); };
      show("");
      const options = { name: attachment.name, folder: images ? names[index].folder : null, extras, exact };
      let result;
      try {
        result = await wait.race((attachment.format === "PDF" ? pdfToMarkdown : officeToMarkdown)(attachment, options, { progress: show, signal }));
      } catch (error) {
        if (signal?.aborted) throw stopped();
        if (files.length === 1) throw error;
        throw new Error(`${attachment.name} · ${error?.message || "Dosya dönüştürülemedi."} Bu dosyayı listeden çıkarıp yeniden deneyebilirsiniz.`, { cause: error });
      }
      for (const [path, bytes] of result.files) pictures[path] = bytes;
      documents.push({ name: attachment.name, markdown: result.markdown, warnings: result.warnings, checks: result.checks });
    }
  } finally {
    wait.end();
  }
  const one = merged && documents.length > 1;
  if (one) {
    const markdown = documents.map((document, index) => withOwnNotes(document.markdown, index)).join("\n");
    documents.unshift({ name: "Birleşik metin", markdown, warnings: [], checks: [] });
  }
  const texts = one ? { "belgeler.md": documents[0].markdown } : Object.fromEntries(documents.map(({ markdown }, index) => [`${names[index].base}.md`, markdown]));
  const paths = Object.keys(texts);
  if (paths.length === 1 && !Object.keys(pictures).length) {
    return { bytes: strToU8(texts[paths[0]]), mimeType: "text/markdown;charset=utf-8", extension: "md", fileCount: 1, documents };
  }
  const entries = Object.fromEntries([...paths.map(path => [path, [strToU8(texts[path]), { level: 6 }]]), ...Object.entries(pictures).map(([path, bytes]) => [path, [bytes, { level: 0 }]])]);
  return { bytes: zipSync(entries), mimeType: "application/zip", extension: "zip", fileCount: paths.length + Object.keys(pictures).length, documents };
}
