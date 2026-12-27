// What single lines of text look like: endings, markers, numbers.

export const softHyphen = "\u00ad";
export const lineHyphen = /[-\u00ad\u2010]$/u;

// Lower case that keeps ı and i apart in Turkish texts.
export const lower = (text, language) => text.toLocaleLowerCase(language === "tr" ? "tr" : "en");

// Letters and digits only, for comparing texts that differ in spaces, hyphens or case.
// All four forms of the Turkish i become one, because PDFs and bookmarks mix them up.
export function letters(text) {
  return text.normalize("NFKC").replace(/[İIıi]\u0307?/g, "i").toLowerCase().normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export const endsSentence = text => /[.!?…:;][\p{Pf}\p{Pe}"'’”»)\]]*\s*\p{N}{0,3}$/u.test(text.trimEnd());
export const endsFully = text => /[.!?…][\p{Pf}\p{Pe}"'’”»)\]]*\s*$/u.test(text.trimEnd());
export const startsLower = text => /^[\p{Ps}\p{Pi}"'‘“«]*\p{Ll}/u.test(text.trimStart());
export const startsUpper = text => /^[\p{Ps}\p{Pi}"'‘“«]*\p{Lu}/u.test(text.trimStart());

const romanPattern = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
const romanValues = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

export function romanValue(text) {
  if (!text || !romanPattern.test(text)) return null;
  const values = [...text.toLowerCase()].map(letter => romanValues[letter]);
  return values.reduce((sum, value, index) => value < (values[index + 1] || 0) ? sum - value : sum + value, 0);
}

// Markers that open an item of a list. "strong" ones are no ordinary characters of a sentence.
const strongBullet = /^([•◦▪▫‣⁃●○■□◆◇♦➢➤➔►▸▶✓✔❖✦★☆∙⋅∘⦁\uf0b7\uf0a7\uf0d8\uf0fc\uf076\uf02d\uf06f\uf0a8])\s*/u;
const weakBullet = /^([-–—*·+−])(\s+|$)/u;
const numbered = /^(\(?)((?:\p{Nd}{1,3})|[ivxlcdm]{1,6}|\p{L})([.)])(\)?)(?:\s+|$)/iu;

// Reads the marker at the start of a line: { kind, style, value, length } or null.
export function readMarker(text) {
  const start = text.length - text.trimStart().length;
  const rest = text.slice(start);
  const strong = strongBullet.exec(rest);
  if (strong) return { kind: "bullet", style: strong[1], value: null, length: start + strong[0].length };
  const weak = weakBullet.exec(rest);
  if (weak) return { kind: "dash", style: weak[1], value: null, length: start + weak[0].length };
  const number = numbered.exec(rest);
  if (!number) return null;
  const [all, open, body, close, second] = number;
  if (second || (open && close !== ")")) return null;
  const style = `${open}#${close}`;
  const length = start + all.length;
  if (/^\p{Nd}+$/u.test(body)) return { kind: "number", style, value: Number(body), length };
  const options = [];
  if ([...body].length === 1) options.push({ style: `${style}a`, value: body.toLowerCase().codePointAt(0) - 96 });
  const roman = romanValue(body);
  if (roman) options.push({ style: `${style}i`, value: roman });
  if (!options.length) return null;
  return { kind: "letter", style: options[0].style, value: options[0].value, options, upper: body !== body.toLowerCase(), length };
}

// A number in front of a title such as 2, 2.1, 3.1.4, A.2 or IV.
const titleNumber = /^((?:\p{Nd}{1,3}|[A-Z])(?:\.\p{Nd}{1,3})*|[IVXLC]+)(\.|\))?\s+(?=\S)/u;
export function readTitleNumber(text) {
  const match = titleNumber.exec(text.trim());
  if (!match) return null;
  if (/^\p{L}$/u.test(match[1]) && !match[2] && !/^[A-Z]\s{2}/.test(text.trim())) return null;
  return { parts: match[1].split("."), dotted: !!match[2], length: match[0].length };
}

// Compares without regard to case. Capital İ and I and small ı all count as i, because the usual
// rules for case do not bring İÇİNDEKİLER and içindekiler, or KISIM and kısım, together.
export const fold = text => text.replace(/[İIı]/g, "i").toLowerCase();
const folded = pattern => ({ test: text => pattern.test(fold(text)), exec: text => pattern.exec(fold(text)) });

export const titleLabel = folded(/^(chapter|part|appendix|section|book|bölüm|kisim|kitap|ek|ünite|kesim|fasil|kapitel|teil|anhang|chapitre|partie|annexe|cap[íi]tulo|ap[ée]ndice|anexo|parte|capitolo|appendice)\s+(\p{Nd}{1,3}|[ivxlc]+|[a-z]|one|two|three|four|five|six|seven|eight|nine|ten)\.?:?\s*$/u);
export const titleLabelFirst = folded(/^\s*((\p{Nd}{1,2}|[ivxlc]+)\s*\.\s*|(birinci|ikinci|üçüncü|dördüncü|beşinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu)\s+)(bölüm|kisim|kitap|ünite|kesim)\s*:?\s*$/u);

export const captionStart = folded(/^\s*(şekil|sekil|tablo|çizelge|cizelge|resim|grafik|harita|görsel|fotoğraf|figure|fig\.|table|chart|image|photo|map|listing|abbildung|abb\.|tabelle|tableau|figura|tabla)\s*[-–]?\s*((\p{Nd}+|[ivxlc]+|[a-z])([.\-–]\p{Nd}+)*)\s*([.:)\-–—|]|\s|$)/u);
export const contentsTitle = folded(/^\s*(içindekiler|içerik|içindekiler tablosu|contents|table of contents|inhalt|inhaltsverzeichnis|sommaire|table des matières|índice|contenido|indice)\s*:?\s*$/u);
export const notesTitle = folded(/^\s*(\d+\.?\s+)?(notlar|son\s?notlar|dipnotlar|notes|endnotes|end notes|notas|anmerkungen|endnoten|note)\s*:?\s*$/u);

// What note boxes are called. It names the kind of the box and is no title.
export const noteWord = folded(/^\s*(not|uyari|dikkat|önemli|önemli not|ipucu|tehlike|note|notes|warning|caution|tip|important|attention|hint|danger|nota|aviso|advertencia|atención|importante|consejo|achtung|hinweis|wichtig|warnung|remarque|avertissement)\s*[:.!]?\s*$/u);

// Dots that lead the eye to a page number.
export const leader = /(?:\s*[.…·‧_]\s*){4,}/u;

export const ornament = /^\s*([*✱✲✳❋❦❧☙⁂•·~◆◇■□—–-]\s*){1,5}$/u;
