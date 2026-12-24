// Worker entry for Word conversion. The conversion itself lives in ./convert.js.
import { convertWord, inspectWord as inspect, maxWordFileBytes, WordError } from "./convert.js";
import { fallbackFamily } from "./fonts.js";
import sansRegular from "../udf-fonts/LiberationSans-Regular.ttf?url";
import sansBold from "../udf-fonts/LiberationSans-Bold.ttf?url";
import sansItalic from "../udf-fonts/LiberationSans-Italic.ttf?url";
import sansBoldItalic from "../udf-fonts/LiberationSans-BoldItalic.ttf?url";
import serifRegular from "../udf-fonts/LiberationSerif-Regular.ttf?url";
import serifBold from "../udf-fonts/LiberationSerif-Bold.ttf?url";
import serifItalic from "../udf-fonts/LiberationSerif-Italic.ttf?url";
import serifBoldItalic from "../udf-fonts/LiberationSerif-BoldItalic.ttf?url";
import monoRegular from "../word-fonts/LiberationMono-Regular.ttf?url";
import monoBold from "../word-fonts/LiberationMono-Bold.ttf?url";
import monoItalic from "../word-fonts/LiberationMono-Italic.ttf?url";
import monoBoldItalic from "../word-fonts/LiberationMono-BoldItalic.ttf?url";
import carlitoRegular from "../word-fonts/Carlito-Regular.ttf?url";
import carlitoBold from "../word-fonts/Carlito-Bold.ttf?url";
import carlitoItalic from "../word-fonts/Carlito-Italic.ttf?url";
import carlitoBoldItalic from "../word-fonts/Carlito-BoldItalic.ttf?url";
import caladeaRegular from "../word-fonts/Caladea-Regular.ttf?url";
import caladeaBold from "../word-fonts/Caladea-Bold.ttf?url";
import caladeaItalic from "../word-fonts/Caladea-Italic.ttf?url";
import caladeaBoldItalic from "../word-fonts/Caladea-BoldItalic.ttf?url";
import fallbackRegular from "../word-fonts/PDFBrenntYedek-Regular.ttf?url";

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
      throw new WordError("Yazı tipi yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.", { cause });
    });
    fonts.set(url, font);
  }
  return fonts.get(url);
}

async function readFile(file) {
  if (!file.size || file.size > maxWordFileBytes) throw new WordError("50 MB veya daha küçük, geçerli bir DOCX seçin.");
  return new Uint8Array(await file.arrayBuffer());
}

export async function inspectWord(file) {
  inspect(await readFile(file));
  return {};
}

export async function wordToPdf(file, customFonts) {
  try {
    return await convertWord(await readFile(file), { customFonts, loadFont });
  } catch (error) {
    if (error instanceof WordError) throw error;
    throw new WordError("Bu belge dönüştürülemedi. Belgeyi Word’de PDF olarak dışa aktarabilirsiniz.", { cause: error });
  }
}
