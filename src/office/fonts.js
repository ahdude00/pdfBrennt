// Which bundled font stands in for a font that a Word document names.
import { udfFontFamilyKey } from "../udf-font-presets.js";

// Same advance widths as the font they replace, so lines and pages break in the same places.
const metricTwins = new Map([
  ["calibri", "Carlito"], ["carlito", "Carlito"], ["cambria", "Caladea"], ["caladea", "Caladea"],
  ["arial", "Liberation Sans"], ["helvetica", "Liberation Sans"], ["liberation sans", "Liberation Sans"], ["arimo", "Liberation Sans"],
  ["times new roman", "Liberation Serif"], ["times", "Liberation Serif"], ["liberation serif", "Liberation Serif"], ["tinos", "Liberation Serif"],
  ["courier new", "Liberation Mono"], ["courier", "Liberation Mono"], ["liberation mono", "Liberation Mono"], ["cousine", "Liberation Mono"],
]);
const lookalikes = [
  [/^(calibri|aptos|candara|corbel|gill sans|lato)/u, "Carlito"],
  [/mono|code|consol|typewriter|courier/u, "Liberation Mono"],
  [/georgia|garamond|palatino|antiqua|bookman|century|constantia|baskerville|didot|(^|[^s-])serif|roman/u, "Liberation Serif"],
];
// Word's font table states the kind of a font that is not known here.
const kinds = new Map([["roman", "Liberation Serif"], ["modern", "Liberation Mono"]]);

// Draws the characters that the other bundled fonts lack, such as ₺, ☐ and ✓.
export const fallbackFamily = "PDF Brennt Yedek";
// Fonts used for their symbols. The engine turns the codes of the first group into
// characters; the second group is used for check boxes and signs.
const symbolCodes = /^(symbol|wingdings|webdings|mt extra)/u;
const symbolText = /^(ms gothic|segoe ui (symbol|emoji)|noto (sans symbols|emoji)|zapf dingbats)/u;

// Returns { family, exact } for the stand-in, or null when the engine should decide.
export function standInFor(name, kind) {
  const key = udfFontFamilyKey(name);
  if (key === udfFontFamilyKey(fallbackFamily) || symbolText.test(key)) return { family: fallbackFamily, exact: true };
  if (symbolCodes.test(key)) return null;
  const twin = metricTwins.get(key);
  if (twin) return { family: twin, exact: true };
  const family = lookalikes.find(([pattern]) => pattern.test(key))?.[1] ?? kinds.get(kind) ?? "Liberation Sans";
  return { family, exact: false };
}
