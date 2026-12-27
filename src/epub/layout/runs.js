// Turns lines into runs of text: joins words that were cut at a line end and keeps the type.
import { needsSpace, textOf } from "./segments.js";
import { lower, softHyphen } from "./text.js";
import { centerY, overlapX, width } from "./util.js";

const wordPattern = /[\p{L}\p{M}\p{N}]+(?:[-\u2010'’][\p{L}\p{M}\p{N}]+)*/gu;

// Words as they stand within lines. They tell whether a hyphen at a line end belongs to the word.
export function collectWords(lines, language) {
  const words = new Map();
  const add = word => words.set(word, (words.get(word) || 0) + 1);
  for (const line of lines) {
    const found = textOf(line).replaceAll(softHyphen, "").match(wordPattern) || [];
    for (const word of found) {
      const plain = lower(word, language).replaceAll("\u2010", "-");
      add(plain);
      if (plain.includes("-")) for (const part of plain.split("-")) add(part);
    }
  }
  return words;
}

// "join" drops the hyphen, "keep" leaves it, both without a space.
export function resolveHyphen(before, after, { words, language }) {
  if (before.endsWith(softHyphen)) return "join";
  const head = /[\p{L}\p{M}\p{N}]+(?:[-\u2010][\p{L}\p{M}\p{N}]+)*(?=[-\u2010]$)/u.exec(before)?.[0];
  const tail = /^[\p{L}\p{M}\p{N}]+/u.exec(after)?.[0];
  if (!head || !tail) return "keep";
  if (/^\p{Lu}/u.test(tail) && !/^\p{Lu}+$/u.test(head + tail)) return "keep";
  if (/\p{N}$/u.test(head) || /^\p{N}/u.test(tail)) return "keep";
  const [first, second] = [lower(head, language).replaceAll("\u2010", "-"), lower(tail, language)];
  const joined = words.get(first + second) || 0;
  const kept = words.get(`${first}-${second}`) || 0;
  if (joined !== kept) return joined > kept ? "join" : "keep";
  // self-explanatory, state-of-the-art: a word with a hyphen inside is hardly cut at another place.
  if (language !== "tr" && first.includes("-") && (words.get(second) || 0) > 1) return "keep";
  // Two words that are both common on their own and never seen as one, in languages that write compounds with a hyphen.
  if (language !== "tr" && first.length > 3 && second.length > 3 && (words.get(first.split("-").at(-1)) || 0) > 2 && (words.get(second) || 0) > 2) return "keep";
  return "join";
}

const sameTarget = (a, b) => a === b || (a && b && a.url === b.url && a.page === b.page && Math.abs((a.y ?? 0) - (b.y ?? 0)) < 0.5);

function linkFor(box, links) {
  return links.find(link => centerY(box) > link.box[1] - 1 && centerY(box) < link.box[3] + 1 && overlapX(link.box, box) > Math.min(width(box) * 0.6, 200)) || null;
}

const isOver = ({ from, to }, x) => x > from - 0.3 && x < to + 0.3;

// Cuts a piece where a link, or a line through or under the letters, begins or ends.
function piecesOf(item, links) {
  const touching = links.filter(link => centerY(item.box) > link.box[1] - 1 && centerY(item.box) < link.box[3] + 1 && overlapX(link.box, item.box) > item.size * 0.15);
  const strokes = item.strokes || [];
  const strokesAt = x => ({ strike: strokes.some(stroke => stroke.kind === "strike" && isOver(stroke, x)), underline: strokes.some(stroke => stroke.kind === "underline" && isOver(stroke, x)) });
  if (!touching.length && !strokes.length) return [{ text: item.text, link: null }];
  if (!item.chars) return [{ text: item.text, link: linkFor(item.box, links), ...strokesAt((item.box[0] + item.box[2]) / 2) }];
  const pieces = [];
  let index = 0;
  for (const letter of item.text) {
    const x0 = item.chars[index];
    index += letter.length;
    const x1 = item.chars[index] ?? item.box[2];
    const middle = (x0 + x1) / 2;
    const link = touching.find(({ box }) => middle > box[0] && middle < box[2]) || null;
    const { strike, underline } = strokesAt(middle);
    const last = pieces.at(-1);
    if (last && last.link === link && last.strike === strike && last.underline === underline) last.text += letter;
    else pieces.push({ text: letter, link, strike, underline });
  }
  return pieces;
}

function scriptOf(item, line) {
  if (line.loose || line.slanted) return null;
  const lift = line.base - item.base;
  const small = item.size < line.size * 0.87;
  if (lift > line.size * (small ? 0.12 : 0.26)) return "sup";
  if (-lift > line.size * (small ? 0.07 : 0.25)) return "sub";
  return null;
}

// Colours too pale for a white page, or no colour at all, are not worth keeping.
function readableColor(color) {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color || "");
  if (!hex) return null;
  const [r, g, b] = hex.slice(1).map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= 3 && Math.max(r, g, b) - Math.min(r, g, b) > 0.08 ? color.toLowerCase() : null;
}

// A sign or ligature from another font, such as a single "fi", takes the type of its word.
const isStray = item => /^(ff?[il]?|\p{S})$/u.test(item.text);

function typeOf(items, index) {
  const item = items[index];
  if (!isStray(item)) return item;
  const [before, after] = [items[index - 1], items[index + 1]];
  if (before && item.box[0] - before.box[2] < item.size * 0.4 && !isStray(before)) return before;
  return after && after.box[0] - item.box[2] < item.size * 0.4 && !isStray(after) ? after : item;
}

const flags = ["bold", "italic", "mono", "sup", "sub", "strike", "underline", "color", "link"];
const sameStyle = (a, b) => flags.every(flag => flag === "link" ? sameTarget(a.link, b.link) : (a[flag] || null) === (b[flag] || null));

// While a text grows it is kept in portions of this many letters, and every look back ends there.
// Otherwise the work for a line would grow with the length of the paragraph.
const portion = 1500;

function push(runs, run) {
  const last = runs.at(-1);
  if (last && last.text.length < portion && sameStyle(last, run)) last.text += run.text;
  else runs.push({ ...run });
}

// Puts the portions together again.
function joinPortions(runs) {
  const joined = [];
  let parts = [];
  const close = () => {
    if (joined.length) joined.at(-1).text = parts.join("");
  };
  for (const run of runs) {
    if (joined.length && sameStyle(joined.at(-1), run)) parts.push(run.text);
    else {
      close();
      joined.push({ ...run });
      parts = [run.text];
    }
  }
  close();
  return joined;
}

const raisedDigits = "⁰¹²³⁴⁵⁶⁷⁸⁹";

// Raised digits that are letters of their own become ordinary digits in a raised run.
function pushWithSigns(runs, run) {
  for (const part of run.text.split(/([⁰¹²³⁴-⁹]+)/u)) {
    if (!part) continue;
    if (raisedDigits.includes(part[0])) push(runs, { ...run, sub: undefined, sup: true, text: [...part].map(digit => raisedDigits.indexOf(digit)).join("") });
    else push(runs, { ...run, text: part });
  }
}

function appendSpace(runs) {
  const last = runs.at(-1);
  if (last && !/\s$/.test(last.text)) last.text += " ";
}

// Whether an address goes on in the next line without a space.
function addressGoesOn(runs, next, link, nextMono) {
  const last = runs.at(-1);
  const tail = /\S+$/.exec(runs.slice(-4).map(run => run.text).join(""))?.[0] || "";
  const head = /^\S+/.exec(next)?.[0] || "";
  // A path in a type of fixed width is cut after a stroke or a dot.
  if (last?.mono && nextMono && /\S[/_.]$/.test(tail) && !/\.\.$/.test(tail) && (/^[a-z\d]/.test(head) || /[/_]/.test(tail) && !/^\p{Lu}/u.test(head))) return true;
  if (!/(?:https?:\/\/|www\.|ftp:\/\/)/i.test(tail)) return false;
  if (link?.url && sameTarget(link, last.link)) {
    const seam = tail.replace(/^.*?(?=https?:|www\.|ftp:)/i, "").slice(-12) + head.replace(/[)\].,;:]+$/, "").slice(0, 6);
    if (link.url.toLowerCase().includes(seam.toLowerCase())) return true;
  }
  if (/[/_=&?%#]$/.test(tail)) return !/^[\p{Lu}(]/u.test(head) || /[/=]/.test(head);
  return /^[/?&=#%]/.test(head) || (/[-.]$/.test(tail) && /[/.=]/.test(head) && startsPlain(head));
}
const startsPlain = text => /^[a-z\d]/.test(text);

// lines: with items sorted by x. skip: letters of the first line to leave out, such as a list
// marker; spaces do not count.
export function makeRuns(lines, book, { skip = 0, page = null, plain = false } = {}) {
  const runs = [];
  lines.forEach((line, lineIndex) => {
    const links = book.linksOf(line.page ?? page);
    let previous = null;
    let rest = lineIndex === 0 ? skip : 0;
    const items = line.items;
    if (runs.length) {
      const text = textOf(line);
      const last = runs.at(-1);
      const tail = runs.slice(-6).map(run => run.text).join("");
      const link = piecesOf(items[0], links)[0].link;
      if (/[\p{L}\p{N}][-\u00ad\u2010]$/u.test(tail) && !/\s$/.test(tail) && /^[\p{L}\p{N}]/u.test(text)) {
        if (addressGoesOn(runs, text, link, items[0].mono)) { /* an address keeps its hyphen */ }
        else if (resolveHyphen(tail, text, book) === "join") last.text = last.text.replace(/[-\u00ad\u2010]$/u, "");
      } else if (/[—]$/.test(tail) && !/\s[—]$/.test(tail)) { /* a long dash needs no space */ }
      else if (!addressGoesOn(runs, text, link, items[0].mono)) appendSpace(runs);
    }
    for (const [index, item] of items.entries()) {
      const type = typeOf(items, index);
      let started = false;
      for (const piece of piecesOf(item, links)) {
        let { text } = piece;
        if (rest > 0) {
          let cut = 0;
          while (cut < text.length && rest > 0) {
            if (text[cut].trim()) rest -= 1;
            cut += 1;
          }
          text = text.slice(cut).trimStart();
          if (!text) continue;
        }
        if (!text) continue;
        if (!started && previous && runs.length && needsSpace(previous, item, runs.at(-1).text)) appendSpace(runs);
        started = true;
        // A soft hyphen within a line is not visible and not needed.
        text = text.replace(/\u00ad(?!$)/g, "").replace(/[\t\r\n\u00a0\u2000-\u200a\u202f\u3000]+/g, " ").replace(/[\u200b\ufeff\u0000-\u001f]/g, "").replace(/ {2,}/g, " ");
        if (runs.length ? /\s$/.test(runs.at(-1).text) : true) text = text.trimStart();
        if (!text) continue;
        const run = { text, link: piece.link };
        if (piece.strike) run.strike = true;
        if (piece.underline && !piece.link) run.underline = true;
        const script = scriptOf(item, line);
        if (!plain) {
          if (type.bold) run.bold = true;
          if (type.italic) run.italic = true;
          if (type.mono && !book.mono) run.mono = true;
          if (script) run[script] = true;
          if (!piece.link && type.color !== book.color) {
            const color = readableColor(type.color);
            if (color) run.color = color;
          }
        } else if (script) run[script] = true;
        pushWithSigns(runs, run);
      }
      previous = item;
    }
  });
  if (runs.length) runs.at(-1).text = runs.at(-1).text.replace(/\s+$/, "").replace(/\u00ad$/u, "-");
  while (runs.length && !runs.at(-1).text) runs.pop();
  // The space after a word in another type belongs to the plain text beside it.
  for (let index = 0; index < runs.length - 1; index += 1) {
    const [run, next] = [runs[index], runs[index + 1]];
    if (!/\s$/.test(run.text) || !(run.mono || run.link || run.sup || run.sub || run.strike || run.underline) || next.link) continue;
    run.text = run.text.trimEnd();
    if (run.text || /^\s/.test(next.text)) next.text = ` ${next.text.trimStart()}`;
  }
  return joinPortions(runs.filter(run => run.text));
}

export const runsText = runs => runs.map(run => run.text).join("");

// Removes the bold type of headings and head cells, and other styles named.
export function withoutBold(runs, others = []) {
  const joined = [];
  for (const { bold, ...run } of runs) {
    for (const name of others) delete run[name];
    joined.push(run);
  }
  return joinPortions(joined);
}
