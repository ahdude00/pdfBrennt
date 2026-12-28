// Puts recognised words on the pages of a PDF as text that is not drawn. The page looks as
// before and its images keep their bytes; readers find, select and copy the words.
import {
  beginText, endText, PDFDocument, popGraphicsState, pushGraphicsState, setCharacterSqueeze, setFontAndSize,
  setTextMatrix, setTextRenderingMode, showText, TextRenderingMode,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

// `pages` holds { pageNumber, words } with words as { text, x0, y0, x1, y1, size }: the ends of
// the word on its base line and its height, in the units of the page.
export async function addTextLayer(bytes, pages, fontBytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  document.registerFontkit(fontkit);
  const font = await document.embedFont(fontBytes, { subset: true, features: { liga: false, clig: false, calt: false, kern: false } });
  const known = new Set(font.getCharacterSet());
  for (const { pageNumber, words } of pages) {
    const page = document.getPage(pageNumber - 1);
    // A name of its own: the page can hold the text layer of an earlier run, whose font numbers its
    // letters differently.
    let fontKey;
    const operators = [];
    for (const { text, x0, y0, x1, y1, size } of words) {
      const content = [...text.normalize("NFC")].filter(character => known.has(character.codePointAt(0))).join("");
      const length = Math.hypot(x1 - x0, y1 - y0);
      const natural = content && size > 0 ? font.widthOfTextAtSize(content, size) : 0;
      if (!natural || !length) continue;
      const [cos, sin] = [(x1 - x0) / length, (y1 - y0) / length];
      fontKey ??= page.node.newFontDictionary("PdfBrenntOcr", font.ref);
      // Squeezed to the width of the printed word, so that the marked area fits. The space
      // separates the words when a reader looks for several.
      operators.push(setFontAndSize(fontKey, size), setCharacterSqueeze(100 * length / natural),
        setTextMatrix(cos, sin, -sin, cos, x0, y0), showText(font.encodeText(`${content} `)));
    }
    if (!operators.length) continue;
    page.pushOperators(pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible), ...operators, endText(), popGraphicsState());
  }
  const result = await document.save({ updateFieldAppearances: false });
  return { bytes: result, mimeType: "application/pdf", pageCount: document.getPageCount(), fileCount: 1 };
}
