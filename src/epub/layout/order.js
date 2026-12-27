// The order in which the parts of a page are read: columns from left to right, full-width parts
// between them, narrow notes in the margin after the text beside them.
// A part is { box, base, size, bold, mono, text, segment } for text and { box, figure } for anything else.
import { centerX, clusterValues, height, median, overlapY, unionAll, width } from "./util.js";

const isText = part => !!part.segment;

// Rough count of the printed lines in a set of parts.
function countRows(parts) {
  let rows = 0;
  let last = -Infinity;
  for (const part of [...parts].sort((a, b) => a.base - b.base)) {
    if (part.base - last > part.size * 0.6) {
      rows += 1;
      last = part.base;
    }
  }
  return rows;
}

// Words found in blocks for signatures.
const signature = /(^|[^\p{L}])(imza|kaşe|başkan[ıi]?|üye|h[aâ]kim|k[aâ]tip|müdürü?|memuru?|avukat|av\.|vekili|kiracı|kiralayan|kiraya veren|alıcı|satıcı|işveren|işçi|taraf|yetkili(si)?|onay(layan)?|hazırlayan|tanık|şahit|danışman|jüri|teslim (eden|alan)|signature|signed|witness|director|chairman|landlord|tenant|seller|buyer|date)(?=$|[^\p{L}])/iu;

// Two short blocks beside each other, such as two signatures, are read one after the other. A
// label with its value, with a colon or a number between them, is read across.
export function standSideBySide(left, right, size) {
  // With three blocks only the two at the strip are compared.
  const columnsOf = parts => {
    const groups = [];
    for (const part of [...parts].sort((a, b) => a.box[0] - b.box[0])) {
      const last = groups.at(-1);
      if (last && part.box[0] < last.end + size) {
        last.parts.push(part);
        last.end = Math.max(last.end, part.box[2]);
      } else groups.push({ parts: [part], end: part.box[2] });
    }
    return groups.map(group => group.parts.sort((a, b) => a.base - b.base));
  };
  const [l, r] = [columnsOf(left).at(-1), columnsOf(right)[0]];
  const rows = [countRows(l), countRows(r)];
  if (Math.min(...rows) < 2 || Math.max(...rows) > 8 || rows[0] !== l.length || rows[1] !== r.length) return false;
  const [a, b] = [l, r].map(parts => unionAll(parts.map(part => part.box)));
  if (b[0] - a[2] < size * 2.5 || Math.abs(a[1] - b[1]) > size * 1.5) return false;
  if (r.some(part => /^\s*[:=]/.test(part.text)) || l.some(part => /:\s*$/.test(part.text))) return false;
  const texts = [...l, ...r].map(part => part.text || "");
  if (r.filter(part => /^[\d\s.,%₺$€/-]+$/.test(part.text || "")).length > r.length * 0.5) return false;
  const isCentered = parts => {
    const middle = centerX(parts[0].box);
    const widths = parts.map(part => width(part.box));
    return parts.every(part => Math.abs(centerX(part.box) - middle) < size * 0.7) && Math.max(...widths) - Math.min(...widths) > size * 1.5;
  };
  // Signatures are short: a few words in a line.
  if (texts.reduce((sum, text) => sum + text.split(/\s+/).length, 0) > texts.length * 4) return false;
  return (isCentered(l) && isCentered(r)) || (texts.some(text => signature.test(text.toLocaleLowerCase("tr"))) && Math.min(width(a), width(b)) > Math.max(width(a), width(b)) * 0.35);
}

const top = parts => Math.min(...parts.map(part => part.box[1]));
const bottom = parts => Math.max(...parts.map(part => part.box[3]));
const within = (parts, from, to) => parts.filter(part => part.box[3] > from && part.box[1] < to);

// Judges the two sides of a white strip: "columns", "aside-left", "aside-right" or null.
function judge(left, right, size) {
  const [leftText, rightText] = [left.filter(isText), right.filter(isText)];
  if (leftText.length < 2 || rightText.length < 2) return null;
  const from = Math.max(top(left), top(right));
  const to = Math.min(bottom(left), bottom(right));
  if (to - from < size * 2.2) return null;
  const [leftRows, rightRows] = [countRows(within(leftText, from, to)), countRows(within(rightText, from, to))];
  const describe = parts => {
    const box = unionAll(parts.map(part => part.box));
    const widths = parts.map(part => width(part.box));
    return { width: width(box), fill: median(widths) / Math.max(1, width(box)), size: median(parts.map(part => part.size)), mono: parts.filter(part => part.mono).length / parts.length };
  };
  const [l, r] = [describe(leftText), describe(rightText)];
  const totalRight = countRows(rightText);
  const wide = Math.max(l.width, r.width);
  // Notes in the margin are set small and leave the main text unbroken.
  const tall = parts => bottom(parts) - top(parts);
  if (l.width < r.width * 0.55 && l.size < r.size * 0.93 && tall(rightText) >= tall(leftText) * 0.8 && l.width > size * 2.5) return "aside-left";
  if (r.width < l.width * 0.55 && r.size < l.size * 0.93 && tall(leftText) >= tall(rightText) * 0.8 && r.width > size * 2.5) return "aside-right";
  if (leftRows < 3 || rightRows < 3) return null;
  // The columns inside program text are not columns of the page.
  if (l.mono > 0.8 && r.mono > 0.8) return null;
  if (l.width < size * 7 || r.width < size * 7) return null;
  if (Math.min(l.width, r.width) < wide * 0.4 && Math.min(leftRows, rightRows) < Math.max(leftRows, rightRows) * 0.6) return null;
  // Labels with explanations beside them are read row by row.
  const starts = within(rightText, from, to).filter(part => leftText.some(other => Math.abs(other.base - part.base) < size * 0.2)).length;
  if (leftRows < rightRows * 0.5 && starts >= leftRows * 0.7 && l.width < r.width * (starts >= leftRows * 0.95 ? 1.1 : 0.75)) return null;
  if (leftRows < Math.max(rightRows, totalRight) * 0.85 && starts >= leftRows * 0.95 && l.width < r.width * 0.6) return null;
  return "columns";
}

// Blocks beside each other often stand below the last line of a text. Stretches without a wide
// gap are tried together, the longest first.
function findBlocks(zone, strip, size) {
  const chunks = [];
  for (const part of [...zone].sort((a, b) => a.box[1] - b.box[1])) {
    const last = chunks.at(-1);
    if (last && part.box[1] - last.end < size * 0.9) {
      last.parts.push(part);
      last.end = Math.max(last.end, part.box[3]);
    } else chunks.push({ parts: [part], end: part.box[3] });
  }
  if (chunks.length > 12) return null;
  for (let length = chunks.length; length > 0; length -= 1) {
    for (let first = chunks.length - length; first >= 0; first -= 1) {
      const parts = chunks.slice(first, first + length).flatMap(chunk => chunk.parts);
      if (!parts.every(isText)) continue;
      const left = parts.filter(part => part.box[2] <= strip[0] + 0.1);
      const right = parts.filter(part => part.box[0] >= strip[1]);
      if (left.length > 1 && right.length > 1 && Math.abs(top(left) - top(right)) < size * 1.5 && standSideBySide(left, right, size)) return { left, right, from: top(parts), to: bottom(parts), walled: true };
    }
  }
  return null;
}

// Finds the strips of white that part the text into columns.
function findStrip(parts, size) {
  const texts = parts.filter(isText);
  if (texts.length < 4) return null;
  const minimum = size * 0.75;
  const edges = clusterValues(texts.map(part => part.box[0]), size * 0.3);
  const region = unionAll(parts.map(part => part.box));
  let best = null;
  for (const edge of edges) {
    if (edge < region[0] + size * 2.5) continue;
    const strip = [edge - minimum, edge - size * 0.25];
    const crossing = parts.filter(part => part.box[0] < strip[0] + 0.1 && part.box[2] > strip[0] + 0.1 || part.box[0] >= strip[0] + 0.1 && part.box[0] < strip[1]);
    const crossed = new Set(crossing);
    const walls = [...crossing.map(part => [part.box[1], part.box[3]]), [region[3] + 1, region[3] + 2]].sort((a, b) => a[0] - b[0]);
    let from = region[1] - 1;
    for (const [start, end] of walls) {
      if (start - from > size * 2.5) {
        const zone = parts.filter(part => !crossed.has(part) && (part.box[1] + part.box[3]) / 2 > from && (part.box[1] + part.box[3]) / 2 < start);
        const left = zone.filter(part => part.box[2] <= strip[0] + 0.1);
        const right = zone.filter(part => part.box[0] >= strip[1]);
        const blocks = left.length && right.length ? findBlocks(zone, strip, size) : null;
        if (blocks && (!best || best.score < blocks.to - blocks.from)) best = { score: blocks.to - blocks.from, kind: "blocks", ...blocks };
        const kind = !blocks && left.length && right.length ? judge(left, right, size) : null;
        if (kind) {
          const tall = Math.min(bottom(left), bottom(right)) - Math.max(top(left), top(right));
          const score = tall * (kind.startsWith("aside") ? 0.6 : 1);
          if (!best || score > best.score * 1.05) best = { score, kind, left, right, from, to: start, walled: start <= region[3] };
        }
      }
      from = Math.max(from, end);
    }
  }
  return best;
}

const looksLikeHeading = (part, size) => isText(part) && (part.size > size * 1.1 || part.bold);

// A short heading over two columns stands on one side only, but does not belong to that column.
function findCut(strip, size) {
  const { left, right } = strip;
  const pitch = size * 1.25;
  const sorted = [...left].sort((a, b) => a.box[1] - b.box[1]);
  const rightTop = top(right);
  const rightBottom = bottom(right);
  for (let index = 0; index < sorted.length; index += 1) {
    const part = sorted[index];
    const above = sorted.slice(0, index);
    const gapAbove = above.length ? part.box[1] - bottom(above) : Infinity;
    if (!looksLikeHeading(part, size)) {
      // Text that goes on under both columns after a clear gap.
      if (strip.walled && above.length > 2 && gapAbove > pitch * 0.8 && part.box[1] > rightBottom && Math.abs(bottom(above) - rightBottom) < pitch * 1.5) return part.box[1];
      continue;
    }
    const clear = !within(right, part.box[1] - size * 0.3, part.box[3] + size * 0.2).length;
    if (!clear) continue;
    if (part.box[3] <= rightTop) return index === 0 && sorted[1] ? { above: part } : part.box[1];
    if (gapAbove < size * 0.5) continue;
    const before = right.filter(other => other.box[3] <= part.box[1] + 1);
    // With nothing beside or below it over the full width, the heading belongs to its column.
    if (!strip.walled && before.length === right.length) continue;
    if (before.length && Math.abs(bottom(above.length ? above : [part]) - bottom(before)) < pitch * 1.6) return part.box[1];
  }
  return null;
}

// Returns leaves in reading order: { parts, box, aside?, single? }.
export function readingOrder(parts, size, depth = 0) {
  if (!parts.length) return [];
  const strip = depth < 12 ? findStrip(parts, size) : null;
  if (!strip) return [{ parts, box: unionAll(parts.map(part => part.box)) }];
  const middle = part => (part.box[1] + part.box[3]) / 2;
  const own = new Set([...strip.left, ...strip.right]);
  const rest = parts.filter(part => !own.has(part));
  let above = rest.filter(part => middle(part) <= (strip.from + strip.to) / 2);
  let below = rest.filter(part => middle(part) > (strip.from + strip.to) / 2);
  let { left, right } = strip;
  const cut = strip.kind === "columns" ? findCut(strip, size) : null;
  if (cut?.above) {
    above = [...above, cut.above];
    left = left.filter(part => part !== cut.above);
  } else if (cut !== null) {
    const all = [...left, ...right];
    const [upper, lower] = [all.filter(part => part.box[1] < cut - 0.01), all.filter(part => part.box[1] >= cut - 0.01)];
    if (upper.length && lower.length) {
      return [...readingOrder([...above, ...upper], size, depth + 1), ...readingOrder([...lower, ...below], size, depth + 1)];
    }
  }
  if (strip.kind.startsWith("aside")) {
    const side = strip.kind === "aside-left" ? left : right;
    const main = strip.kind === "aside-left" ? right : left;
    const flow = readingOrder([...above, ...main, ...below], size, depth + 1);
    return [...flow, { parts: side, box: unionAll(side.map(part => part.box)), aside: true }];
  }
  // In blocks such as signatures every line stands for itself.
  const side = parts => readingOrder(parts, size, depth + 1).map(leaf => strip.kind === "blocks" ? { ...leaf, single: true } : leaf);
  return [...readingOrder(above, size, depth + 1), ...side(left), ...side(right), ...readingOrder(below, size, depth + 1)];
}

// How often the order jumps back up inside one stretch. High values mean that nothing was understood.
export function jumps(parts) {
  let count = 0;
  for (let index = 1; index < parts.length; index += 1) {
    const [before, after] = [parts[index - 1], parts[index]];
    if (after.box[3] < before.box[1] - height(before.box) && centerX(after.box) < before.box[2] && overlapY(before.box, after.box) < 0) count += 1;
  }
  return count;
}
