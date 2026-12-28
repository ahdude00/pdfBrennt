// Finds the printed contents page and the index, whose lines are entries and not sentences.
import { describe, textOf } from "./segments.js";
import { contentsTitle, romanValue } from "./text.js";
import { clusterValues } from "./util.js";

const dots = /\s*(?:[.…·‧_]\s*){3,}/u;
const filler = /[\s.…·‧_]/u;

// The number at the end of a line and the text before it. A space or two dots stand between them.
// Read from the end letter by letter: a pattern for all of it takes seconds on long gaps.
function splitEnding(line) {
  const text = line.trimEnd();
  let start = text.length;
  while (start && !filler.test(text[start - 1])) start -= 1;
  const number = text.slice(start);
  if (!/^(\d{1,4}|[ivxlc]{1,7})$/iu.test(number) || !/(\s|[.…·‧_]{2})$/u.test(text.slice(Math.max(0, start - 2), start))) return null;
  let end = start;
  while (end && filler.test(text[end - 1])) end -= 1;
  return { text: text.slice(0, end), number };
}

// Splits "2.1 Method . . . . 17" into its text and number.
export function readEntry(line) {
  const text = textOf(line);
  const match = splitEnding(text);
  const dotted = dots.test(text);
  if (!match) return { text: text.replace(new RegExp(`${dots.source}\\s*$`, "u"), ""), number: null, dotted };
  const last = line.segments.at(-1);
  const apart = line.segments.length > 1 && /^[\s.…·‧_]*(\d{1,4}|[ivxlc]+)\s*$/iu.test(textOf(last)) && last.box[0] - line.segments.at(-2).box[2] > line.size * 1.2;
  if (!dotted && !apart) return { text, number: null, dotted };
  const value = /\d/.test(match.number) ? Number(match.number) : romanValue(match.number);
  if (!value) return { text, number: null, dotted };
  return { text: match.text.replace(new RegExp(`${dots.source}\\s*$`, "u"), "").trimEnd(), number: match.number, value, roman: !/\d/.test(match.number), dotted };
}

// Contents without dots look like a table with numbers. They start below their title and go on
// over the next pages as long as the lines end in rising numbers.
export function markContentsPages(sheets, rowsOf) {
  let open = false;
  let last = 0;
  for (const sheet of sheets) {
    const free = sheet.segments.filter(segment => !segment.used);
    const titled = free.some(segment => contentsTitle.test(textOf(segment)));
    const rows = rowsOf(free);
    const values = rows.filter(row => row.segments.length > 1 && /^\d{1,4}$/.test(textOf(row.segments.at(-1)))).map(row => Number(textOf(row.segments.at(-1))));
    const rising = values.filter((value, index) => value >= (index ? values[index - 1] : titled ? 0 : last)).length;
    open = (titled || open) && values.length > 1 && values.length >= rows.length * 0.4 && rising >= values.length * 0.85;
    sheet.contents = open;
    last = values.at(-1) || 0;
  }
}

// Finds the lines of a leaf that are entries: { from, to } or null.
function findRun(leaf, entries, title, open) {
  // Rows of a data file end in numbers too; entries are words in the type of the book.
  const isEntry = index => /\p{L}{2}/u.test(entries[index].text) && (leaf.book.mono || describe(leaf.lines[index]).mono < 0.8);
  const isNumbered = index => entries[index].number !== null && (entries[index].dotted || isEntry(index));
  const first = title >= 0 ? title + 1 : entries.findIndex((_, index) => isNumbered(index));
  if (first < 0) return null;
  let last = -1;
  let count = 0;
  let dotted = 0;
  for (let index = first; index < entries.length; index += 1) {
    if (isNumbered(index)) {
      count += 1;
      if (entries[index].dotted) dotted += 1;
      last = index;
    } else if (index - Math.max(last, first - 1) > 3) break;
  }
  if (last < 0) return null;
  const share = count / (last - first + 1);
  const enough = open ? share >= 0.5 : (count >= 4 || (count >= 2 && dotted === count)) && share >= 0.6;
  if (!enough) return null;
  // The entry above the first number can be a heading of the list without a page.
  const from = title < 0 && first > 0 && first <= 2 && open ? 0 : first;
  return { from, to: last + 1 };
}

// Cuts the entries out as leaves of their own: leaf.entries = "contents" or "index".
export function findEntries(leaves) {
  const result = [];
  let titleSeen = null;
  let previous = null;
  for (const leaf of leaves) {
    const { lines } = leaf;
    const title = lines.findIndex(line => contentsTitle.test(textOf(line)));
    if (title >= 0) titleSeen = leaf.page;
    const entries = lines.map(readEntry);
    const goesOn = titleSeen === leaf.page || (previous?.entries === "contents" && leaf.page - previous.page <= 1);
    const run = lines.length ? findRun(leaf, entries, title, goesOn) : null;
    if (!run) {
      if (lines.length > 5) previous = null;
      result.push(leaf);
      continue;
    }
    const numbered = entries.slice(run.from, run.to).filter(entry => entry.number !== null);
    const values = numbered.filter(entry => !entry.roman).map(entry => entry.value);
    const rising = values.slice(1).filter((value, index) => value >= values[index]).length;
    const kind = values.length < 2 || rising >= (values.length - 1) * 0.85 ? "contents" : "index";
    const top = lines[run.from].box[1];
    const bottom = lines[run.to] ? lines[run.to - 1].box[3] : Infinity;
    const part = (from, to, y0, y1, extra) => {
      const own = { ...leaf, lines: lines.slice(from, to), figures: leaf.figures.filter(({ box }) => box[1] >= y0 && box[1] < y1), ...extra };
      for (const line of own.lines) line.leaf = own;
      if (own.lines.length || own.figures.length) result.push(own);
      return own;
    };
    part(0, run.from, -Infinity, top, {});
    previous = part(run.from, run.to, top, bottom, { entries: kind, entryRows: entries.slice(run.from, run.to) });
    part(run.to, lines.length, bottom, Infinity, {});
  }
  return result;
}

// The entries of a leaf as { lines, text, number, depth }. An entry over two lines becomes one.
export function readEntries(leaf) {
  const rows = [];
  const { lines } = leaf;
  const lefts = clusterValues(lines.map(line => line.box[0]), leaf.lines[0].size * 0.5);
  let open = null;
  lines.forEach((line, offset) => {
    const entry = leaf.entryRows[offset];
    const next = lines[offset + 1];
    const depth = lefts.reduce((best, value, index) => Math.abs(value - line.box[0]) < Math.abs(lefts[best] - line.box[0]) ? index : best, 0);
    if (open) {
      open.lines.push(line);
      open.number = entry.number;
      open.value = entry.value;
    } else rows.push(open = { lines: [line], number: entry.number, value: entry.value, depth });
    // Without a number the entry goes on, unless a new one clearly starts below.
    const goesOn = entry.number === null && next && next.box[0] > line.box[0] + line.size * 0.5 && Math.abs(next.size - line.size) < 0.5 &&
      next.base - line.base < line.size * 1.5 && line.box[2] > leaf.x1 - (leaf.x1 - leaf.x0) * 0.4;
    if (!goesOn) open = null;
  });
  return rows;
}
