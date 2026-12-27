// Cuts the lines of a column into paragraphs. Several weak signs are added up: the distance to the
// line above, the indent, a line that ends early, the type, and how the sentence goes on.
import { describe, textOf } from "./segments.js";
import { endsFully, endsSentence, lineHyphen, startsLower, startsUpper } from "./text.js";
import { centerX, commonValue, overlapY, Tally, width } from "./util.js";

const left = line => line.box[0];
const right = line => line.box[2];

function firstWordWidth(line) {
  const text = textOf(line);
  const word = /^\S+/.exec(text)?.[0].length || 1;
  // A word goes to the next line in parts when it holds a hyphen.
  return width(line.box) * Math.min(word, 14) / Math.max(1, text.length);
}

// The usual distance between two lines, for every type size of the book.
export function measureLeading(leaves) {
  const gaps = new Map();
  for (const { lines } of leaves) {
    for (let index = 1; index < lines.length; index += 1) {
      const [above, line] = [lines[index - 1], lines[index]];
      if (Math.abs(above.size - line.size) > 0.3) continue;
      const gap = line.base - above.base;
      if (gap < line.size * 0.8 || gap > line.size * 2.6) continue;
      const key = Math.round(line.size * 2) / 2;
      if (!gaps.has(key)) gaps.set(key, []);
      gaps.get(key).push(gap);
    }
  }
  const usual = new Map();
  for (const [key, values] of gaps) if (values.length > 3) usual.set(key, commonValue(values, key * 0.06));
  return usual;
}

function leadingAt(leaf, book, size) {
  const key = Math.round(size * 2) / 2;
  leaf.leading ??= measureLeading([leaf]);
  const own = leaf.leading.get(key);
  const usual = book.leading.get(key);
  // A page set wider than the others keeps its own distance, but a page of short paragraphs does not count.
  if (own && usual) return own > usual * 1.12 && leaf.lines.length < 12 ? usual : own;
  return own || usual || size * 1.22;
}

// The edges of the column at the height of every line. Pictures beside the text make it narrower.
export function measureLimits(leaf, obstacles, book) {
  const { lines } = leaf;
  if (!lines.length) return;
  const text = lines.filter(line => line.size < book.size * 1.1);
  const base = text.length ? text : lines;
  let x0 = Math.min(...base.map(left));
  let x1 = Math.max(...base.map(right));
  // A few short lines do not show how wide the column is; other pages do.
  const known = book.frames?.filter(frame => frame.x1 > x1 - 2 && frame.x1 <= (leaf.wall ?? Infinity) &&
    (Math.abs(frame.x0 - x0) < book.size * 3.2 || (frame.x0 < x0 && Math.abs(frame.x0 + frame.x1 - x0 - x1) < book.size)));
  if (lines.length < 10 && known?.length) {
    const frame = known.reduce((best, item) => item.count > best.count ? item : best);
    x0 = Math.min(x0, frame.x0);
    x1 = Math.max(x1, frame.x1);
  }
  leaf.x0 = x0;
  leaf.x1 = x1;
  const beside = line => obstacles.filter(box => overlapY(box, line.box) > 0 && (box[0] > centerX(line.box) || box[2] < centerX(line.box)) &&
    box[0] < x1 + book.size * 2 && box[2] > x0 - book.size * 2);
  for (const line of lines) {
    line.limit = x1;
    line.start = x0;
    for (const box of beside(line)) {
      const same = lines.filter(other => overlapY(box, other.box) > 0);
      if (box[0] > centerX(line.box) && box[0] < x1) line.limit = Math.min(line.limit, Math.max(...same.map(right)));
      if (box[2] < centerX(line.box) && box[2] > x0) line.start = Math.max(line.start, Math.min(...same.map(left)));
    }
  }
  narrowLimits(lines);
  const full = lines.filter(line => Math.abs(line.limit - right(line)) < line.size * 0.12).length;
  leaf.justified = lines.length >= 6 ? full >= lines.length * 0.5 : book.justified;
}

// A part that is set narrower than the column, such as a quotation or the text beside a label,
// shows its own right edge: at least two of its lines end there.
function narrowLimits(lines) {
  for (let from = 0; from < lines.length; from += 1) {
    let to = from;
    let edge = left(lines[from]);
    const inner = lines[from + 1] && hangsOn(lines[from], lines[from + 1]);
    if (inner) edge = left(lines[from + 1]);
    while (to + 1 < lines.length && Math.abs(left(lines[to + 1]) - edge) < lines[from].size * 0.3 && Math.abs(lines[to + 1].size - lines[from].size) < 0.5 &&
      lines[to + 1].base - lines[to].base < lines[from].size * 1.7) to += 1;
    const group = lines.slice(from, to + 1);
    if (group.length >= 3) {
      const most = Math.max(...group.map(right));
      if (group.filter(line => most - right(line) < line.size * 0.2).length >= 2 && group.every(line => line.limit > most + line.size * 1.5)) for (const line of group) line.limit = most;
    }
    from = Math.max(from, to);
  }
}

// Whether a line starts right under a later part of the line above, as beside a label.
const hangsOn = (line, next) => line.segments.slice(1).some(segment => Math.abs(left(segment) - left(next)) < line.size * 0.3);

export function isCentered(line, leaf) {
  const [before, after] = [left(line) - line.start, line.limit - right(line)];
  return before > line.size * 1.4 && Math.abs(before - after) < Math.max(line.size * 0.5, (before + after) * 0.05) && leaf.x1 - leaf.x0 > line.size * 12;
}

const roomLeft = (line, next) => line.limit - right(line) - firstWordWidth(next) - line.size * 0.25;

const sharesSize = (a, b) => a.items.some(item => Math.abs(item.size - b.size) < b.size * 0.03 && item.text.trim().length > 2) ||
  b.items.some(item => Math.abs(item.size - a.size) < a.size * 0.03 && item.text.trim().length > 2);

// Above 2 a new paragraph starts between the two lines.
export function breakScore(line, next, { after, first, item, leaf, book }) {
  const [text, nextText] = [textOf(line), textOf(next)];
  const [style, nextStyle] = [describe(line), describe(next)];
  const size = Math.max(line.size, next.size);
  const gap = next.base - line.base;
  const tolerance = leaf.scanned ? 0.2 : 0.045;
  let score = 0;
  if (gap <= 0) return 9;
  if (Math.abs(line.size - next.size) > size * (leaf.scanned ? 0.25 : 0.05) && !(sharesSize(line, next) && Math.min(line.size, next.size) > size * 0.8)) score += 3.5;
  const leading = leadingAt(leaf, book, size);
  // A tall sign in a line pushes the lines apart.
  const pushed = Math.max(line.picture || 0, next.picture || 0);
  const excess = (gap - Math.max(0, pushed - size * 0.8)) / leading - 1 - tolerance;
  if (excess > 0.05) score += 1.8 + excess * 5;
  if (excess > 1.4) return 9;

  const unfinished = !endsSentence(text);
  const goesOn = unfinished && startsLower(nextText);
  const centered = isCentered(line, leaf) && isCentered(next, leaf);
  const room = roomLeft(line, next);
  const span = Math.max(1, line.limit - line.start);
  const full = room <= size * (leaf.justified ? 0.5 : 0.9);
  if (full) score -= unfinished ? 1.8 : 0.8;
  else score += leaf.justified ? 2.5 + Math.min(2.5, room / span * 5) : 1.2 + Math.min(3, room / span * 6);
  if (lineHyphen.test(text) && /\p{L}[-\u00ad\u2010]$/u.test(text) && startsLower(nextText)) score -= 4;
  else if (goesOn || /\p{Ll}[-\u2010]$/u.test(text)) score -= 3;
  else if (!unfinished && startsUpper(nextText)) score += 0.4;

  if (!centered) {
    // The edge moves where a picture stands beside the text, so indents count from there.
    const from = (line.textLeft ?? left(line)) - line.start;
    const to = left(next) - next.start;
    const hanging = first && hangsOn(line, next);
    const step = hanging ? 0 : to - from;
    if (hanging && excess < 0.25) score -= 2.5;
    const indent = size * 0.6;
    if (step > indent) {
      score += 2.5;
      if (after && left(after) - after.start < to - indent) score += 1;
      if (book.indented) score += 0.7;
      if (line.textLeft === undefined && first && !after) score -= 0.3;
    } else if (step < -indent && !first) score += 2;
    else if (step < -indent && first && line.textLeft === undefined && step < -size * 6) score += 2;
    else if (item !== undefined && Math.abs(left(next) - item) < size * 0.3) score -= excess <= 0.05 ? 5 : 1.5;
  }
  if (style.bold !== nextStyle.bold) score += style.bold && !nextStyle.someBold ? 2.5 : 1.2;
  if (style.italic !== nextStyle.italic) score += 0.8;
  if (style.font !== nextStyle.font && style.mono < 0.5 && nextStyle.mono < 0.5 && style.bold === nextStyle.bold && style.italic === nextStyle.italic) score += 0.5;
  if (style.color !== nextStyle.color) score += 0.8;
  return score;
}

// Small pictures between the words count as words: the line reaches as far as they do.
export function absorbInline(leaf) {
  for (const figure of leaf.figures) {
    const { box } = figure;
    const line = leaf.lines.find(item => (box[3] - box[1]) < item.size * 2.4 && overlapY(item.box, box) > Math.min(box[3] - box[1], item.box[3] - item.box[1]) * 0.6 &&
      box[0] - right(item) < item.size * 1.5 && left(item) - box[2] < item.size * 1.5);
    if (!line) continue;
    figure.inline = line;
    line.picture = Math.max(line.picture || 0, box[3] - box[1]);
    line.box = [Math.min(left(line), box[0]), line.box[1], Math.max(right(line), box[2]), line.box[3]];
  }
}

// Whether the text of one column, page or part goes on in the next one.
export function continues(line, next, { leaf, nextLeaf, after, book }) {
  if (Math.abs(line.size - next.size) > line.size * (leaf.scanned || nextLeaf.scanned ? 0.3 : 0.04) && !sharesSize(line, next)) return false;
  const [text, nextText] = [textOf(line), textOf(next)];
  const [style, nextStyle] = [describe(line), describe(next)];
  if (style.bold && !nextStyle.someBold || nextStyle.bold && !style.someBold) return false;
  if (isCentered(line, leaf) && !startsLower(nextText)) return false;
  const lowerNext = startsLower(nextText);
  if (/\p{L}[-\u00ad\u2010]$/u.test(text) && (lowerNext || text.endsWith("\u00ad"))) return true;
  const unfinished = !endsSentence(text);
  const room = roomLeft(line, next);
  const span = Math.max(1, line.limit - line.start);
  const full = room <= line.size * (leaf.justified ? 0.5 : 1);
  if (unfinished && lowerNext) return room < span * 0.5;
  if (!full) return false;
  const indented = left(next) - (after ? left(after) : next.start) > next.size * 0.6;
  if (indented) return false;
  if (unfinished) return !/^\p{Lu}[^\p{Ll}]*$/u.test(nextText);
  if (endsFully(text) || /[:;]$/.test(text)) return !!book.indented && !!leaf.justified;
  return leaf.justified;
}

// lines carry marker (start of a list item) and textLeft (where its text starts).
export function cutParagraphs(leaf, book) {
  const blocks = [];
  let block = null;
  leaf.lines.forEach((line, index) => {
    const previous = leaf.lines[index - 1];
    const apart = !block || line.marker || line.code !== previous.code || leaf.stops?.has(index);
    const together = block && line.code && previous.code && line.base - previous.base < line.size * 3.2;
    if (!together && (apart || line.base <= previous.base || breakScore(previous, line, { after: leaf.lines[index + 1], first: block.lines.length === 1, item: block.lines[0].textLeft, leaf, book }) >= 2)) {
      block = { lines: [line], leaf, page: leaf.page, code: line.code };
      blocks.push(block);
    } else block.lines.push(line);
  });
  return blocks;
}

// What the whole book says about paragraphs: does it use indents, is it justified, how wide are the columns.
export function measureBook(leaves, size) {
  const frames = [];
  let justified = 0;
  let judged = 0;
  let indents = 0;
  let starts = 0;
  for (const { lines } of leaves) {
    const text = lines.filter(line => Math.abs(line.size - size) < size * 0.08);
    if (text.length < 8) continue;
    const x0 = commonValue(text.map(left), size * 0.2);
    const x1 = Math.max(...text.map(right));
    const frame = frames.find(item => Math.abs(item.x0 - x0) < size && Math.abs(item.x1 - x1) < size);
    if (frame) frame.count += 1;
    else frames.push({ x0, x1, count: 1 });
    const edges = new Tally();
    for (const line of text) edges.add(Math.round(right(line)));
    judged += 1;
    if (Math.max(...edges.values()) >= text.length * 0.45) justified += 1;
    for (let index = 1; index < text.length; index += 1) {
      const [above, line] = [text[index - 1], text[index]];
      if (above.limit === undefined && !/[.!?…:”"]$/.test(textOf(above)) || !startsUpper(textOf(line))) continue;
      if (right(above) > x1 - size * 2) continue;
      starts += 1;
      const step = left(line) - x0;
      if (step > size * 0.6 && step < size * 4 && text[index + 1] && Math.abs(left(text[index + 1]) - x0) < size * 0.4) indents += 1;
    }
  }
  return { frames, justified: justified > judged * 0.5, indented: starts > 0 && indents > starts * 0.3 };
}
