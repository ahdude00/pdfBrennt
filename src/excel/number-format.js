// Shows numbers and dates the way Excel shows them on a Turkish computer: 1.234,56 and
// 7 Mart 2026. A workbook stores 1234.56 and the format; the separators, the order of a short
// date and the month names come from the computer. reamkit always writes the English ones, so
// this module takes the place of its core/number-format.js (see tools/office/reamkit.mjs).
import * as english from "../../node_modules/reamkit/dist/esm/core/number-format.js";

export * from "../../node_modules/reamkit/dist/esm/core/number-format.js";

const months = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const shortMonths = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
const days = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const shortDays = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
// The formats that follow the computer's own short date, long date and time.
const systemDates = new Map([[14, "d.mm.yyyy"], [22, "d.mm.yyyy hh:mm"]]);
const turkish = 0x1f;
const ownFormatId = 1_000_000;

let locale = "tr";

export function setNumberLocale(value) {
  locale = value === "en" ? "en" : "tr";
}

// Quoted text, an escaped character, the character after _ or *, and a [bracket code].
const literalPattern = /"[^"]*"|\\.|[_*].|\[[^\]]*\]/gsu;
// Separators inside literal text belong to the text. These stand for them meanwhile.
const protect = text => text.replaceAll(".", "\ue000").replaceAll(",", "\ue001");
const restore = text => text.replaceAll("\ue000", ".").replaceAll("\ue001", ",");
const swap = text => restore(text.replace(/[.,]/gu, mark => (mark === "." ? "," : ".")));

// Applies `change` to the parts of a format code that are not literal text.
function outsideLiterals(code, change, literal = text => text) {
  let result = "";
  let end = 0;
  for (const { 0: text, index } of code.matchAll(literalPattern)) {
    result += change(code.slice(end, index)) + literal(text);
    end = index + text.length;
  }
  return result + change(code.slice(end));
}

function localized(formatted) {
  return {
    ...formatted,
    text: swap(formatted.text),
    parts: formatted.parts.map(part => (part.kind === "text" ? { ...part, text: swap(part.text) }
      : part.kind === "fill" ? { ...part, char: restore(part.char) } : { ...part, text: restore(part.text), widthOf: restore(part.widthOf) })),
  };
}

function isDate(code) {
  return english.isDateFormat(code) || /\[(h+|m+|s+)\]/iu.test(code);
}

function dateParts(rawValue, code, date1904) {
  const tag = /\[\$[^\]]*-([0-9a-f]+)\]/iu.exec(code)?.[1];
  const language = tag ? parseInt(tag, 16) & 0xffff : 0;
  let format = code;
  if (language === 0xf800) format = "d mmmm yyyy dddd";
  else if (language === 0xf400) format = "hh:mm:ss";
  // A format that names another language keeps it.
  else if (language && (language & 0x3ff) !== turkish) return null;
  const date = english.excelSerialToDate(Number(rawValue), date1904);
  if (Number.isNaN(date.getTime())) return null;
  const month = date.getUTCMonth();
  const day = date.getUTCDay();
  const names = { mmm: shortMonths[month], mmmm: months[month], mmmmm: months[month][0], ddd: shortDays[day], dddd: days[day] };
  // An unquoted slash stands for the date separator, which is a dot in Turkish.
  format = outsideLiterals(format, text => text.replace(/AM\/PM|A\/P|\//giu, token => (token === "/" ? "." : token)).replace(/m{3,}|d{3,}/giu, token => {
    const key = token.toLowerCase();
    return `"${names[key] ?? names[key[0].repeat(4)]}"`;
  }));
  const formatted = english.formatNumberParts(rawValue, ownFormatId, new Map([[ownFormatId, format]]), date1904);
  if (!/AM\/PM/iu.test(code)) return formatted;
  const period = text => text.replace(/\bAM\b/gu, "ÖÖ").replace(/\bPM\b/gu, "ÖS");
  return { ...formatted, text: period(formatted.text), parts: formatted.parts.map(part => (part.kind === "text" ? { ...part, text: period(part.text) } : part)) };
}

export function formatNumberParts(rawValue, numFmtId, customFormats, date1904 = false) {
  // A date format can ask for Turkish names itself: [$-41F]d mmmm yyyy.
  const asksForTurkish = /\[\$[^\]]*-41f\]/iu.test(customFormats.get(numFmtId) ?? "");
  if ((locale === "en" && !asksForTurkish) || !rawValue.length || !Number.isFinite(Number(rawValue)) || numFmtId === 49) {
    return english.formatNumberParts(rawValue, numFmtId, customFormats, date1904);
  }
  const code = systemDates.get(numFmtId) ?? english.numberFormatCode(numFmtId, customFormats);
  if (code === undefined) return localized(english.formatNumberParts(rawValue, 0, customFormats, date1904));
  if (isDate(code)) return dateParts(rawValue, code, date1904) ?? english.formatNumberParts(rawValue, numFmtId, customFormats, date1904);
  if (locale === "en") return english.formatNumberParts(rawValue, numFmtId, customFormats, date1904);
  const format = outsideLiterals(code, text => text, protect);
  return localized(english.formatNumberParts(rawValue, ownFormatId, new Map([[ownFormatId, format]]), date1904));
}

export function applyNumberFormat(...args) {
  return formatNumberParts(...args).text;
}

export function generalToWidth(rawValue, fits) {
  const text = english.generalToWidth(rawValue, fits);
  return locale === "en" || !Number.isFinite(Number(rawValue)) ? text : swap(text);
}

export function* generalRenderings(...args) {
  for (const text of english.generalRenderings(...args)) yield locale === "en" ? text : swap(text);
}
