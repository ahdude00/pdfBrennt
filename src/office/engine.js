// Worker entry for Office conversion. The conversions live in ../word, ../excel and ../powerpoint.
import { convertExcel, inspectExcel as inspectWorkbook } from "../excel/convert.js";
import { convertPowerPoint, inspectPowerPoint as inspectPresentation } from "../powerpoint/convert.js";
import { officeToMarkdown as toMarkdown } from "../markdown/office.js";
import { convertWord, inspectWord as inspectDocument } from "../word/convert.js";
import { fallbackFamily } from "./fonts.js";
import { maxOfficeFileBytes, OfficeError } from "./shared.js";
import sansRegular from "../udf-fonts/LiberationSans-Regular.ttf?url";
import sansBold from "../udf-fonts/LiberationSans-Bold.ttf?url";
import sansItalic from "../udf-fonts/LiberationSans-Italic.ttf?url";
import sansBoldItalic from "../udf-fonts/LiberationSans-BoldItalic.ttf?url";
import serifRegular from "../udf-fonts/LiberationSerif-Regular.ttf?url";
import serifBold from "../udf-fonts/LiberationSerif-Bold.ttf?url";
import serifItalic from "../udf-fonts/LiberationSerif-Italic.ttf?url";
import serifBoldItalic from "../udf-fonts/LiberationSerif-BoldItalic.ttf?url";
import monoRegular from "../office-fonts/LiberationMono-Regular.ttf?url";
import monoBold from "../office-fonts/LiberationMono-Bold.ttf?url";
import monoItalic from "../office-fonts/LiberationMono-Italic.ttf?url";
import monoBoldItalic from "../office-fonts/LiberationMono-BoldItalic.ttf?url";
import carlitoRegular from "../office-fonts/Carlito-Regular.ttf?url";
import carlitoBold from "../office-fonts/Carlito-Bold.ttf?url";
import carlitoItalic from "../office-fonts/Carlito-Italic.ttf?url";
import carlitoBoldItalic from "../office-fonts/Carlito-BoldItalic.ttf?url";
import caladeaRegular from "../office-fonts/Caladea-Regular.ttf?url";
import caladeaBold from "../office-fonts/Caladea-Bold.ttf?url";
import caladeaItalic from "../office-fonts/Caladea-Italic.ttf?url";
import caladeaBoldItalic from "../office-fonts/Caladea-BoldItalic.ttf?url";
import fallbackRegular from "../office-fonts/PDFBrenntYedek-Regular.ttf?url";

const fontUrls = {
  "Liberation Sans": { regular: sansRegular, bold: sansBold, italic: sansItalic, boldItalic: sansBoldItalic },
  "Liberation Serif": { regular: serifRegular, bold: serifBold, italic: serifItalic, boldItalic: serifBoldItalic },
  "Liberation Mono": { regular: monoRegular, bold: monoBold, italic: monoItalic, boldItalic: monoBoldItalic },
  Carlito: { regular: carlitoRegular, bold: carlitoBold, italic: carlitoItalic, boldItalic: carlitoBoldItalic },
  Caladea: { regular: caladeaRegular, bold: caladeaBold, italic: caladeaItalic, boldItalic: caladeaBoldItalic },
  [fallbackFamily]: { regular: fallbackRegular },
};
const fonts = new Map();

function loadFont(family, face) {
  const url = fontUrls[family][face];
  if (!fonts.has(url)) {
    const font = fetch(url).then(async response => {
      if (!response.ok) throw new Error(String(response.status));
      return new Uint8Array(await response.arrayBuffer());
    }).catch(cause => {
      // Not kept, so that the next conversion can try again.
      fonts.delete(url);
      throw new OfficeError("Yazı tipi yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.", { cause });
    });
    fonts.set(url, font);
  }
  return fonts.get(url);
}

async function readFile(file) {
  if (!file.size || file.size > maxOfficeFileBytes) throw new OfficeError("50 MB veya daha küçük, geçerli bir dosya seçin.");
  return new Uint8Array(await file.arrayBuffer());
}

async function convert(run, program, form = "PDF") {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OfficeError) throw error;
    throw new OfficeError(`Bu belge dönüştürülemedi. Belgeyi ${program} ${form} olarak dışa aktarabilirsiniz.`, { cause: error });
  }
}

export async function inspectWord(file) {
  inspectDocument(await readFile(file));
  return {};
}

export async function inspectExcel(file) {
  inspectWorkbook(await readFile(file));
  return {};
}

export async function inspectPowerPoint(file) {
  inspectPresentation(await readFile(file));
  return {};
}

export async function officeToMarkdown(file, options) {
  const bytes = await readFile(file);
  const programs = { word: "Word’de", excel: "Excel’de", powerpoint: "PowerPoint’te" };
  return convert(() => toMarkdown(bytes, options), programs[options.kind], "düz metin");
}

export async function powerPointToPdf(file, customFonts) {
  const bytes = await readFile(file);
  return convert(() => convertPowerPoint(bytes, { customFonts, loadFont }), "PowerPoint’te");
}

export async function wordToPdf(file, customFonts) {
  const bytes = await readFile(file);
  return convert(() => convertWord(bytes, { customFonts, loadFont }), "Word’de");
}

export async function excelToPdf(file, customFonts, { layout, numbers }) {
  const bytes = await readFile(file);
  return convert(() => convertExcel(bytes, { customFonts, loadFont, layout, numbers, fileName: file.name }), "Excel’de");
}
