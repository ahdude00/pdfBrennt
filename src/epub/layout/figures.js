// Captions of pictures and tables, formulas that text cannot show, and the blocks made from them.
import { describe, lineText, textOf } from "./segments.js";
import { captionStart, fold, startsLower } from "./text.js";
import { centerX, height, holds, near, overlapX, overlapY, unionAll, width } from "./util.js";

// "Table 3 shows …" opens a sentence, "Table 3. Results" or "Table 3 Results" a caption.
export function opensCaption(part) {
  const text = textOf(part);
  const match = captionStart.exec(text);
  if (!match) return false;
  const rest = text.slice(match[0].length);
  if (/[.:)\-–—|]$/.test(match[0].trim()) || !rest.trim()) return !/^\s*(\(|and |ve |ile )/.test(rest);
  if (/^\s*[,;]/.test(rest)) return false;
  return !startsLower(rest) || describe(part).italic || (part.items[0].bold && !describe(part).bold);
}

const isTableWord = text => /^\s*(tablo|çizelge|cizelge|table|tabelle|tableau|tabla)/.test(fold(text));

// Gives every picture, drawing and table the caption beside it and takes that out of the text.
export function claimCaptions(figures, segments, size) {
  const free = () => segments.filter(segment => !segment.used);
  const reach = size * 2.8;
  for (const start of free().filter(opensCaption).sort((a, b) => a.base - b.base)) {
    if (start.used) continue;
    const forTable = isTableWord(textOf(start));
    let best = null;
    for (const figure of figures) {
      if (figure.caption || figure.type === "formula") continue;
      const { box } = figure;
      const across = overlapX(box, start.box);
      if (across <= 0 && !near(box, start.box, size * 2, 0) && !near(box, start.box, size * 8, reach)) continue;
      const below = start.box[1] - box[3];
      const above = box[1] - start.box[3];
      const beside = across <= 0 && overlapY(box, start.box) > 0 ? Math.max(start.box[0] - box[2], box[0] - start.box[2]) : Infinity;
      const distance = Math.min(below > -size * 0.6 ? Math.max(0, below) : Infinity, above > -size * 0.6 ? Math.max(0, above) : Infinity, beside);
      const wanted = forTable === (figure.type === "table") ? 0 : size * 0.8;
      const side = forTable ? (above > -size * 0.6 ? 0 : size * 0.7) : (below > -size * 0.6 ? 0 : size * 0.7);
      // A caption above its picture can be several lines high.
      const limit = above > 0 && above < Infinity ? reach + size * 2.6 : reach;
      if (distance > limit + size * 3) continue;
      // Farther away only when nothing stands between them.
      const [y0, y1] = below > 0 ? [box[3], start.box[1]] : [start.box[3], box[1]];
      if (distance > limit && free().some(segment => segment !== start && segment.box[1] > y0 - 1 && segment.box[3] < y1 + 1 && overlapX(segment.box, box) > 0)) continue;
      const cost = distance + wanted + side * (distance > limit ? 3 : 1);
      if (!best || cost < best.cost) best = { cost, figure };
    }
    if (!best) continue;
    const lines = captionLines(start, best.figure, segments, size);
    best.figure.caption = lines;
    lines.flat().forEach(segment => { segment.used = "caption"; });
  }
  // Small or slanted text right below a picture explains it, also without a number.
  for (const figure of figures) {
    if (figure.caption || figure.type === "table" || figure.type === "formula") continue;
    const under = free().filter(segment => segment.box[1] - figure.box[3] > -size * 0.3 && segment.box[1] - figure.box[3] < size * 1.2 && overlapX(segment.box, figure.box) > 0);
    if (under.length !== 1) continue;
    const [start] = under;
    const style = describe(start);
    if (start.size > size * 0.95 && !style.italic) continue;
    if (style.mono > 0.5 || start.box[0] < figure.box[0] - size * 2 || start.box[2] > figure.box[2] + size * 2) continue;
    if (Math.abs(centerX(start.box) - centerX(figure.box)) > size * 1.5 && Math.abs(start.box[0] - figure.box[0]) > size) continue;
    const lines = captionLines(start, figure, segments, size);
    if (lines.length > 4) continue;
    figure.caption = lines;
    lines.flat().forEach(segment => { segment.used = "caption"; });
  }
}

function captionLines(start, figure, segments, size) {
  const row = other => segments.filter(segment => !segment.used && Math.abs(segment.base - other.base) < other.size * 0.3 &&
    segment.box[0] > other.box[0] - size && segment.box[0] - other.box[2] < size * 2.5);
  const lines = [row(start)];
  const x0 = Math.min(start.box[0], figure.box[0]) - size;
  const x1 = Math.max(unionAll(lines[0].map(segment => segment.box))[2], figure.box[2]) + size;
  let step = start.size * 1.42;
  for (;;) {
    const last = lines.at(-1);
    const lastBox = unionAll(last.map(segment => segment.box));
    const next = segments.filter(segment => !segment.used && segment.base - last[0].base > start.size * 0.7 && segment.base - last[0].base < step &&
      Math.abs(segment.size - start.size) < start.size * 0.05 && segment.box[0] > x0 && segment.box[2] < x1 && overlapX(segment.box, lastBox) > 0).sort((a, b) => a.box[0] - b.box[0]);
    if (!next.length || opensCaption(next[0])) break;
    // The line above was full, so the caption goes on; a short line ends it.
    const full = lastBox[2] > unionAll(lines.flat().map(segment => segment.box))[2] - start.size * 5;
    const centered = Math.abs(centerX(lastBox) - centerX(unionAll(next.map(segment => segment.box)))) < size * 0.6;
    if (!full && !centered) break;
    if (figure.box[1] > last[0].base && next[0].box[1] > figure.box[1]) break;
    step = Math.min(step, (next[0].base - last[0].base) * 1.12);
    lines.push(next);
    if (lines.length > 14) break;
  }
  return lines;
}

const mathName = /(^|\+)(cmmi|cmsy|cmex|cmbsy|cmmib|msam|msbm|eufm|euex|eusm|rsfs|mtsy|mtmi|mtex|rtx?mi|txsy|txex|txmi|pxsy|pxex|pxmi|lasy|wasy|stmary|esint|xits-?math|stix.*math|latinmodernmath|asana-?math|.*-?math(-|$)|cambriamath|symbol(mt)?$|mathematicalpi|euclid(symbol|extra))/i;
const bigName = /(^|\+)(cmex|mtex|txex|pxex|euex|esint)/i;

export function findMathFonts(fonts) {
  const math = new Set();
  const big = new Set();
  for (const [id, { name }] of fonts) {
    const plain = (name || "").replace(/\s/g, "");
    if (mathName.test(plain)) math.add(id);
    if (bigName.test(plain)) big.add(id);
  }
  return { math, big };
}

const isWordy = (segment, math) => segment.items.filter(item => !math.has(item.font)).flatMap(item => item.text.match(/\p{L}{3,}/gu) || []).length;

// Formulas in two dimensions on lines of their own: fractions, sums, matrices. They stay as they
// are painted. Returns them as figures; formulas inside a sentence are only reported.
export function findFormulas(segments, rules, { math, big }, size) {
  const formulas = [];
  const inline = [];
  const free = () => segments.filter(segment => !segment.used);
  // Large signs hang below their baseline, unlike letters.
  const reachOf = segment => segment.items.some(item => big.has(item.font)) ? unionAll([segment.box, [segment.box[0], segment.base, segment.box[2], segment.base + segment.size * 1.45]]) : segment.box;
  const seeds = [];
  const isMath = segment => segment.items.some(item => math.has(item.font));
  for (const rule of rules) {
    if (rule.direction !== "level" || rule.used || width(rule.box) > size * 30) continue;
    const above = free().filter(segment => overlapX(segment.box, rule.box) > 0 && rule.box[1] - segment.base > -size * 0.1 && rule.box[1] - segment.base < size * 1.1);
    const below = free().filter(segment => overlapX(segment.box, rule.box) > 0 && segment.base - rule.box[3] > size * 0.3 && segment.base - rule.box[3] < size * 1.5);
    const parts = [...above, ...below];
    if (!above.length || !below.length) continue;
    // Above and below the bar of a fraction stand short parts that do not reach past it.
    if (parts.some(segment => segment.box[0] < rule.box[0] - size * 0.6 && segment.box[2] > rule.box[2] + size * 0.6)) continue;
    if (parts.some(segment => isWordy(segment, math) > 3) || !(parts.some(isMath) || width(rule.box) < size * 6)) continue;
    if (!parts.some(isMath) && !parts.every(segment => width(segment.box) < size * 8)) continue;
    seeds.push({ box: unionAll([rule.box, ...parts.map(segment => segment.box)]), rules: [rule], parts });
  }
  const large = segment => segment.items.some(item => big.has(item.font)) || /[∫∬∮∑∏√⎛-⎿]/u.test(textOf(segment));
  for (const segment of free()) if (large(segment)) seeds.push({ box: [...reachOf(segment)], rules: [], parts: [segment] });
  for (const seed of seeds) {
    if (seed.parts.some(segment => segment.used)) continue;
    let { box } = seed;
    const members = new Set(seed.parts);
    for (let changed = true; changed;) {
      changed = false;
      for (const segment of free()) {
        if (members.has(segment)) continue;
        const beside = overlapY(segment.box, box) > Math.min(height(segment.box), height(box)) * 0.35 && near(segment.box, box, size * 4, 0);
        const touching = isMath(segment) && isWordy(segment, math) < 2 && near(segment.box, box, size * 0.5, size * 0.1);
        const small = segment.size < size * 0.87 && textOf(segment).length < 8 && near(segment.box, box, size * 0.2, size * 0.35);
        const counter = overlapY(segment.box, box) > height(segment.box) * 0.5 && /^\s*[([]\p{L}?\.?\d+([.\-–]\d+)*[a-z]?[)\]]\s*$/u.test(textOf(segment)) && segment.box[0] > box[2];
        if (!beside && !touching && !small && !counter) continue;
        members.add(segment);
        box = unionAll([box, reachOf(segment)]);
        changed = true;
      }
    }
    const list = [...members];
    if (list.reduce((sum, segment) => sum + isWordy(segment, math), 0) > 4) {
      inline.push(box);
      continue;
    }
    list.forEach(segment => { segment.used = "formula"; });
    const bars = rules.filter(rule => !rule.used && holds([box[0] - 1, box[1] - 2, box[2] + 1, box[3] + 2], rule.box, 0));
    bars.forEach(rule => { rule.used = true; });
    formulas.push({ type: "formula", box: unionAll([box, ...bars.map(rule => rule.box)]), items: bars.flatMap(rule => rule.items), segments: list });
  }
  // Rows of one group of formulas.
  for (let index = 1; index < formulas.length; index += 1) {
    const other = formulas.findIndex((formula, position) => position < index && near(formula.box, formulas[index].box, 0, size * 0.6));
    if (other < 0) continue;
    const [formula] = formulas.splice(index, 1);
    formulas[other] = { ...formulas[other], box: unionAll([formulas[other].box, formula.box]), items: [...formulas[other].items, ...formula.items], segments: [...formulas[other].segments, ...formula.segments] };
    index -= 1;
  }
  return { formulas, inline };
}

const sizeInText = (box, column) => Math.min(1, Math.max(0.01, Math.round(width(box) / Math.max(1, column) * 1000) / 1000));

// All pieces of text and graphics of a drawing in the order they were painted.
export function drawingParts(figure, page) {
  const members = new Set(figure.items.map(item => item.whole || item));
  for (const segment of figure.segments || []) for (const item of segment.items) members.add(item.whole || item);
  return page.items.filter(item => members.has(item));
}

// Patterns and masks hold pictures as well.
const imageNames = item => [...(item.type === "image" ? [item.name] : []), ...[...item.svg.matchAll(/href="images\/([^"#?]+)"/g)].map(([, name]) => name), ...(item.images ?? [])];

export function figureBlock(figure, sheet, column, caption) {
  const { page } = sheet;
  const items = drawingParts(figure, sheet.source);
  const alternative = figure.alt || (caption ? caption.map(run => run.text).join("") : "");
  if (items.length === 1 && items[0].type === "image" && !sheet.turned) {
    return { type: "image", name: items[0].name, share: sizeInText(figure.box, column), alt: alternative, ...(caption ? { caption } : {}), page: page.number };
  }
  const labels = [...(figure.segments || [])].sort((a, b) => a.base - b.base || a.box[0] - b.box[0]).map(segment => lineText(segment.items)).join(" ");
  const margin = figure.type === "formula" ? 0.5 : 1;
  const box = sheet.turned ? figure.box : unionAll([figure.box, ...items.map(item => item.box)]);
  const area = [Math.max(0, box[0] - margin), Math.max(0, box[1] - margin), Math.min(page.width, box[2] + margin), Math.min(page.height, box[3] + margin)].map(value => Math.round(value * 100) / 100);
  return {
    type: "drawing", box: area, svg: sheet.turned ? [`<g transform="${sheet.turned}">${items.map(item => item.svg).join("")}</g>`] : items.map(item => item.svg), fonts: [...new Set(items.filter(item => item.type === "text").map(item => item.font))],
    images: [...new Set(items.flatMap(imageNames))], share: sizeInText(box, column),
    alt: (alternative || labels).slice(0, 400), ...(caption ? { caption } : {}), page: page.number,
  };
}
