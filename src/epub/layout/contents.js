// Finds the printed contents page and the index, whose lines are entries and not sentences.
import { textOf } from "./segments.js";
import { contentsTitle, romanValue } from "./text.js";
import { clusterValues } from "./util.js";

const dots = /\s*(?:[.…·‧_]\s*){3,}/u;
const ending = /^(.*?)[\s.…·‧_]*?(?:\s|[.…·‧_]{2})\s*(\d{1,4}|[ivxlc]{1,7})\s*$/iu;

// Splits "2.1 Method . . . . 17" into its text and number.
export function readEntry(line) {
  const text = textOf(line);
  const match = ending.exec(text);
  const dotted = dots.test(text);
  if (!match) return { text: text.replace(new RegExp(`${dots.source}\\s*$`, "u"), ""), number: null, dotted };
  const last = line.segments.at(-1);
  const apart = line.segments.length > 1 && /^[\s.…·‧_]*(\d{1,4}|[ivxlc]+)\s*$/iu.test(textOf(last)) && last.box[0] - line.segments.at(-2).box[2] > line.size * 1.2;
  if (!dotted && !apart) return { text, number: null, dotted };
  const value = /\d/.test(match[2]) ? Number(match[2]) : romanValue(match[2]);
  if (!value) return { text, number: null, dotted };
  return { text: match[1].replace(new RegExp(`${dots.source}\\s*$`, "u"), "").trimEnd(), number: match[2], value, roman: !/\d/.test(match[2]), dotted };
}

// Marks leaves whose lines are entries: leaf.entries = "contents" or "index".
export function findEntries(leaves) {
  let titleSeen = null;
  let previous = null;
  for (const leaf of leaves) {
    const lines = leaf.lines;
    const title = lines.findIndex(line => contentsTitle.test(textOf(line)));
    if (title >= 0) titleSeen = leaf.page;
    if (!lines.length) continue;
    const entries = lines.map(readEntry);
    const numbered = entries.filter(entry => entry.number !== null);
    const rest = lines.length - Math.max(0, title) - (title >= 0 ? 1 : 0);
    const enough = numbered.length >= 4 && numbered.length >= rest * 0.5 || (titleSeen === leaf.page || previous?.entries === "contents" && leaf.page - previous.page <= 1) && numbered.length >= 1 && numbered.length >= rest * 0.5;
    if (!enough) {
      if (leaf.lines.length > 5) previous = null;
      continue;
    }
    const values = numbered.filter(entry => !entry.roman).map(entry => entry.value);
    const rising = values.slice(1).filter((value, index) => value >= values[index]).length;
    const ordered = values.length < 2 || rising >= (values.length - 1) * 0.85;
    leaf.entries = ordered ? "contents" : "index";
    leaf.entriesFrom = title >= 0 ? title + 1 : lines.findIndex((_, index) => entries[index].number !== null || (entries[index + 1]?.number ?? null) !== null);
    if (leaf.entriesFrom < 0) leaf.entriesFrom = 0;
    leaf.entryRows = entries;
    previous = leaf;
  }
}

// The entries of a leaf as { lines, text, number, depth }. An entry over two lines becomes one.
export function readEntries(leaf) {
  const rows = [];
  const lines = leaf.lines.slice(leaf.entriesFrom);
  const lefts = clusterValues(lines.map(line => line.box[0]), leaf.lines[0].size * 0.5);
  let open = null;
  lines.forEach((line, offset) => {
    const entry = leaf.entryRows[leaf.entriesFrom + offset];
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

export { dots as leaderDots };
