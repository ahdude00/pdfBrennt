// Puts the pieces of text of a page together: pieces that touch become a segment, segments on
// one baseline become a line. Segments stay apart where a column might end.
import { overlapX, overlapY, Tally, union, width } from "./util.js";

const scriptRatio = 0.86;

export function dominantSize(items, loose = false) {
  if (loose) {
    // In a scan every word has a size of its own; the one in the middle is right.
    const list = items.map(item => [item.size, item.text.trim().length || 0.1]).sort((a, b) => a[0] - b[0]);
    let rest = list.reduce((sum, [, count]) => sum + count, 0) / 2;
    return list.find(([, count]) => (rest -= count) <= 0)?.[0] ?? 10;
  }
  const sizes = new Tally();
  for (const item of items) sizes.add(Math.round(item.size * 5) / 5, item.text.trim().length || 0.1);
  const main = sizes.top() || items[0]?.size || 10;
  // In a formula the small letters can be more than the large ones, and yet they hang on those.
  const all = sizes.total();
  let larger = main;
  for (const [size, count] of sizes) if (size > larger && size < main * 1.6 && count >= all * 0.2) larger = size;
  return larger;
}

function refresh(part) {
  part.items.sort((a, b) => a.box[0] - b.box[0]);
  part.size = dominantSize(part.items, part.loose);
  const main = part.items.filter(item => Math.abs(item.size - part.size) < 0.3);
  const bases = new Tally();
  for (const item of main) bases.add(Math.round(item.base * 4) / 4, item.text.trim().length || 0.1);
  part.base = part.loose ? part.items.map(item => item.base).sort((a, b) => a - b)[part.items.length >> 1] : bases.top() ?? part.items[0].base;
  part.box = part.items.map(item => item.box).reduce(union);
  return part;
}

// Whether two pieces can stand on one line: the same baseline, or a small raised or lowered one.
function sameLine(a, b) {
  const [big, small] = a.size >= b.size ? [a, b] : [b, a];
  const lift = big.base - small.base;
  // The words of a scan do not stand exactly on one line.
  if (a.loose || b.loose) return Math.abs(lift) < Math.min(big.size, small.size * 1.4) * 0.38;
  // The lowered letter in names such as LaTeX.
  const lone = [a, b].some(part => part.items?.length === 1 && part.items[0].text.trim().length === 1 || part.text?.trim().length === 1);
  if (lone && Math.abs(lift) < big.size * 0.26 && Math.max(a.box[0] - b.box[2], b.box[0] - a.box[2]) < big.size * 0.12) return true;
  if (Math.abs(lift) <= big.size * 0.14) return true;
  if (small.size > big.size * scriptRatio) return false;
  return lift > 0 ? lift < big.size * 0.62 : -lift < big.size * 0.36;
}

// Two copies of a word at almost one place imitate bold type or a shadow.
function withoutCopies(items) {
  const seen = new Map();
  return items.filter(item => {
    const key = `${item.text.trim()}|${Math.round(item.size)}`;
    const others = seen.get(key) || [];
    const copy = others.find(other => Math.abs(other.box[0] - item.box[0]) < item.size * 0.12 &&
      Math.abs(other.base - item.base) < item.size * 0.12);
    if (copy) {
      copy.bold ||= Math.abs(copy.box[0] - item.box[0]) > 0.01 || Math.abs(copy.base - item.base) > 0.01;
      return false;
    }
    seen.set(key, [...others, item]);
    return true;
  });
}

// A piece can run over a wide gap, such as a table row written in one go. It is cut there.
// chars holds the place of every letter; from here on it is measured from the edge of the page.
function cutAtGaps(item) {
  const { text, size } = item;
  if (item.angle || item.chars?.length !== text.length) return [{ ...item, chars: null, whole: item }];
  const from = item.start?.[0] ?? item.box[0];
  const chars = item.chars.map(value => from + value);
  const cuts = [];
  for (let index = 1; index < text.length - 1; index += 1) {
    if (text[index].trim() || !text[index - 1].trim()) continue;
    let next = index;
    while (next < text.length && !text[next].trim()) next += 1;
    if (next < text.length && chars[next] - chars[index] > size * 1.15) cuts.push([index, next]);
  }
  const parts = [];
  let begin = 0;
  for (const [end, next] of [...cuts, [text.length, text.length]]) {
    parts.push({ ...item, whole: item, text: text.slice(begin, end), chars: chars.slice(begin, end),
      box: [begin ? chars[begin] : item.box[0], item.box[1], end < text.length ? chars[end] : item.box[2], item.box[3]] });
    begin = next;
  }
  return parts;
}

export function prepareText(items) {
  // Some programs draw © as a ring that already means ©, with a letter in it.
  const rings = items.filter(item => /^[©®℗]$/.test(item.text.trim()));
  const inRing = item => /^[crp]$/i.test(item.text.trim()) && rings.some(({ box }) => item.box[0] > box[0] && item.box[2] < box[2] && Math.abs(item.base - box[3]) < item.size);
  return withoutCopies(items.filter(item => item.text.trim() && !(rings.length && inRing(item))).flatMap(cutAtGaps));
}

// Joins pieces that touch on one line. Wider gaps stay open until the columns are known.
export function buildSegments(items, loose = false) {
  const segments = [];
  let last = null;
  const gapLimit = 0.8;
  const fits = (segment, item) => {
    if (!sameLine(segment, item)) return false;
    // A drop cap or an oversized sign is no part of the line beside it.
    if (Math.max(segment.size, item.size) > Math.min(segment.size, item.size) * 2.2) return false;
    const gap = Math.max(item.box[0] - segment.box[2], segment.box[0] - item.box[2]);
    const size = Math.max(segment.size, item.size);
    return gap < size * gapLimit && gap > -Math.max(size * 0.6, Math.min(width(segment.box), width(item.box)) * 0.5);
  };
  for (const item of items) {
    if (last && fits(last, item)) {
      last.items.push(item);
      if (!loose && item.size > last.size * 1.02) [last.size, last.base] = [item.size, item.base];
      last.box = union(last.box, item.box);
    } else {
      last = { loose, items: [item], size: item.size, base: item.base, box: [...item.box] };
      segments.push(last);
    }
  }
  segments.forEach(refresh);
  segments.sort((a, b) => a.base - b.base);
  // Raised numbers and accents are often painted later than the line they belong to.
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    for (let other = index + 1; other < segments.length; other += 1) {
      const next = segments[other];
      if (next.base - segment.base > Math.max(segment.size, next.size) * 0.7) break;
      if (!fits(segment, next)) continue;
      segment.items.push(...next.items);
      refresh(segment);
      segments.splice(other, 1);
      other = index;
    }
  }
  return segments;
}

// Joins the segments of one column to lines, from top to bottom.
export function buildLines(segments) {
  const lines = [];
  for (const segment of [...segments].sort((a, b) => b.size - a.size || a.base - b.base)) {
    const line = lines.find(other => sameLine(other, segment) && overlapY(other.box, segment.box) > 0 &&
      other.segments.every(part => overlapX(part.box, segment.box) < segment.size * 0.6) && Math.max(other.size, segment.size) < Math.min(other.size, segment.size) * 2.2);
    if (line) {
      line.items.push(...segment.items);
      line.segments.push(segment);
      line.box = union(line.box, segment.box);
    } else lines.push({ loose: segment.loose, items: [...segment.items], segments: [segment], size: segment.size, base: segment.base, box: [...segment.box] });
  }
  for (const line of lines) {
    refresh(line);
    line.segments.sort((a, b) => a.box[0] - b.box[0]);
  }
  return lines.sort((a, b) => a.base - b.base || a.box[0] - b.box[0]);
}

// The words of some pieces on one line, with the spaces that only show as gaps.
export function lineText(items) {
  let text = "";
  let previous;
  for (const item of items) {
    if (previous && needsSpace(previous, item, text)) text += " ";
    text += item.text;
    previous = item;
  }
  return text.replace(/\s+/g, " ").trim();
}

export function needsSpace(previous, item, text = previous.text) {
  if (/\s$/.test(text) || /^\s/.test(item.text)) return false;
  return item.box[0] - previous.box[2] > Math.min(previous.size, item.size) * 0.14;
}

export const textOf = part => part.text ??= lineText(part.items);

export function describe(line) {
  if (line.style) return line.style;
  let total = 0;
  let bold = 0;
  let italic = 0;
  let mono = 0;
  const fonts = new Tally();
  const colors = new Tally();
  for (const item of line.items) {
    const count = item.text.replace(/\s/g, "").length;
    total += count;
    if (item.bold) bold += count;
    if (item.italic) italic += count;
    if (item.mono) mono += count;
    fonts.add(item.font, count);
    colors.add(item.color, count);
  }
  const share = count => count / Math.max(1, total);
  line.style = { bold: share(bold) > 0.95, someBold: bold > 0, italic: share(italic) > 0.95, mono: share(mono), font: fonts.top(), color: colors.top(), count: total };
  return line.style;
}
