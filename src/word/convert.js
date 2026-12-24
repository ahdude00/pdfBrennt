// DOCX → PDF conversion core. It has no browser dependencies: the caller supplies the
// bundled fonts through `loadFont`.
import { strFromU8, unzipSync } from "fflate";
import { docxReader, Ream } from "reamkit";
import { eachRunList, fontSource, openDocument, renderFlow } from "../office/shared.js";

const names = { format: "DOCX", extension: ".docx", program: "Word’de", legacyExtension: ".doc" };

// Ream.parse also recognises encrypted packages.
const open = bytes => openDocument(bytes, input => Ream.parse(input, { readers: [docxReader] }), names);

export function inspectWord(bytes) {
  open(bytes);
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

// The engine keeps the text as it stands with every change accepted and does not say so.
function hasTrackedChanges(bytes) {
  const { "word/document.xml": body } = unzipSync(bytes, { filter: ({ name }) => name === "word/document.xml" });
  return Boolean(body) && /<w:(ins|del|moveFrom|moveTo) /u.test(strFromU8(body, true));
}

export async function convertWord(bytes, { customFonts = new Map(), loadFont }) {
  const { flow, losses } = open(bytes);
  const hadComments = removeComments(flow);
  const fonts = fontSource(flow.fontTable, customFonts, loadFont);
  // Word's own rules for line breaking, line height and tab stops.
  const result = await renderFlow(flow, losses, { fonts, loadFont, layoutProfile: "word" });
  if (hadComments) result.warnings.push("Belgedeki yorumlar PDF’ye eklenmedi.");
  if (hasTrackedChanges(bytes)) result.warnings.push("Belgede izlenen değişiklikler var. PDF, değişiklikler kabul edilmiş haliyle hazırlandı.");
  return result;
}
