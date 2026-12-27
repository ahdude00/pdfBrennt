// Decides which blocks are headings, and of which level.
import { isCentered } from "./paragraphs.js";
import { describe, textOf } from "./segments.js";
import { captionStart, contentsTitle, endsFully, letters, ornament, readTitleNumber, titleLabel, titleLabelFirst } from "./text.js";
import { Tally, width } from "./util.js";

const blockText = block => block.lines.map(textOf).join(" ");
const styleKey = block => {
  const { bold, italic, font } = block.style;
  // Sizes in scans vary, so there they are put into wide steps.
  const step = block.leaf.scanned ? Math.round(Math.log(block.size / block.leaf.book.size) / 0.15) : Math.round(block.size * 2) / 2;
  return [step, bold ? "b" : "", italic ? "i" : "", font].join("|");
};

function prepare(block) {
  block.text = blockText(block);
  block.size = Math.max(...block.lines.map(line => line.size));
  const styles = block.lines.map(describe);
  block.style = { bold: styles.every(style => style.bold), italic: styles.every(style => style.italic), mono: Math.min(...styles.map(style => style.mono)), font: styles[0].font, color: styles[0].color };
}

const withoutNumber = text => letters(text.trim().replace(/^((chapter|part|appendix|section|bölüm|k[ıi]s[ıi]m|ek)\s+)?([\p{Nd}]{1,3}|[A-Z]|[IVXLC]+)?(\.[\p{Nd}]{1,3})*[.):]*\s+/iu, ""));

// Finds the bookmarks in the text. A bookmark gives the surest answer.
function matchOutline(blocks, outline, stops) {
  const byPage = new Map();
  for (const block of blocks) {
    if (block.code || block.entry) continue;
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
  }
  let matched = 0;
  const wanted = new Map();
  for (const entry of outline) {
    const full = letters(entry.title);
    const bare = withoutNumber(entry.title);
    if (!full) continue;
    let best = null;
    for (const page of [entry.page, entry.page + 1, entry.page - 1]) {
      const list = byPage.get(page) || [];
      list.forEach((block, index) => {
        if (block.outline) return;
        let text = "";
        let count = 0;
        // The title can be the start of a block or run over several blocks.
        for (let step = 0; step < 3 && list[index + step]; step += 1) {
          const part = list[index + step];
          if (step && (part.leaf !== block.leaf || part.outline)) break;
          for (let line = 0; line < part.lines.length && count < 6; line += 1) {
            text += ` ${textOf(part.lines[line])}`;
            count += 1;
            const found = letters(text);
            if (found.length > full.length + 14) return;
            const same = found === full || (bare.length > 2 && (found === bare || withoutNumber(text) === bare || withoutNumber(text) === full));
            if (!same) continue;
            const whole = line === part.lines.length - 1;
            const far = entry.y === null || entry.y === undefined ? 0 : Math.abs(block.lines[0].box[1] - entry.y) / 1000;
            const score = (page === entry.page ? 10 : 0) + block.size * 0.2 + (block.lines[0].size > block.leaf.book.size * 1.05 || describe(block.lines[0]).bold ? 3 : 0) + (whole ? 2 : -1.5) - far * 4;
            if (!best || score > best.score) best = { score, block, step, line, whole, list, index };
          }
        }
      });
      if (best && page === entry.page) break;
    }
    if (!best) continue;
    // Inside a paragraph the same words are only a mention, unless they stand out.
    if (!best.whole && best.step === 0) {
      const head = best.block.lines.slice(0, best.line + 1);
      const rest = best.block.lines[best.line + 1];
      if (!head.every(line => describe(line).bold || line.size > rest.size * 1.05 || describe(line).italic || line.limit - line.box[2] > line.size * 4)) continue;
    }
    matched += 1;
    best.block.outline = entry;
    wanted.set(best.block, { entry, step: best.step, line: best.line });
  }
  // Cut and join the blocks so that every title is a block of its own.
  const result = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const want = wanted.get(block);
    if (!want) {
      result.push(block);
      continue;
    }
    const heading = { ...block, lines: [...block.lines], heading: want.entry.level, sure: true };
    let at = index;
    for (let step = 1; step <= want.step; step += 1) {
      at += 1;
      heading.lines.push(...blocks[at].lines);
    }
    const last = blocks[at];
    const rest = last.lines.slice(want.line + 1);
    if (rest.length) heading.lines.splice(heading.lines.length - rest.length);
    heading.marker = null;
    prepare(heading);
    result.push(heading);
    if (rest.length) {
      const remaining = { ...last, lines: rest, marker: null, outline: null };
      prepare(remaining);
      result.push(remaining);
    }
    index = at;
  }
  stops.matched = matched;
  return result;
}

function gapAbove(blocks, index) {
  const [block, before] = [blocks[index], blocks[index - 1]];
  if (!before || before.leaf !== block.leaf) return Infinity;
  return (block.lines[0].base - before.lines.at(-1).base) / block.size;
}

function gapBelow(blocks, index) {
  const [block, next] = [blocks[index], blocks[index + 1]];
  if (!next || next.leaf !== block.leaf) return Infinity;
  return (next.lines[0].base - block.lines.at(-1).base) / next.lines[0].size;
}

// Whether a block looks like a heading by its type and place alone. Returns a weight, 0 for no.
function weigh(blocks, index, book) {
  const block = blocks[index];
  const { text, style, size } = block;
  if (block.code || block.entry || block.note || block.caption || block.quiet) return 0;
  if (block.lines.length > 4 || text.length > 220 || !/\p{L}/u.test(text) || ornament.test(text)) return 0;
  if (captionStart.test(text) && size < book.size * 1.15) return 0;
  if (style.mono > 0.9 && !book.mono && size < book.size * 1.15) return 0;
  const ratio = size / book.size;
  const number = readTitleNumber(text);
  const words = text.split(/\s+/).length;
  // "Chapter 2" on a line of its own is a heading in any type.
  if ((titleLabel.test(text) || titleLabelFirst.test(text)) && block.lines.length === 1 && ratio > 0.9 && gapBelow(blocks, index) > 1) return 2.5;
  if (ratio >= 1.13) {
    // A quotation set in large type ends like a sentence.
    if (/[^.]\.["”’»]?$/.test(text) && !number && words > 4 && ratio < 2) return 0;
    if (words > 28 || (endsFully(text) && !number && words > 9 && ratio < 1.5) || letters(text).length < 2) return 0;
    return ratio >= 1.3 ? 4 : style.bold ? 3 : 2;
  }
  if (ratio < 0.94 || block.lines.length > 3 || words > 22) return 0;
  if (block.marker && block.marker.kind !== "number" && block.marker.kind !== "letter") return 0;
  const [above, below] = [gapAbove(blocks, index), gapBelow(blocks, index)];
  const usual = book.leading.get(Math.round(size * 2) / 2) / size || 1.2;
  const spaced = above > usual * 1.18;
  const ends = /[.,;:]$/.test(text) && !(number && /^\S+$/.test(text));
  const next = blocks[index + 1];
  if (/^\p{Ll}/u.test(text) || /[,;]$/.test(text)) return 0;
  if (style.bold && !book.bold) {
    if (ends && !(number && !/[:;,]$/.test(text))) return 0;
    if (!spaced && below < usual * 1.18 && !number) return 0;
    // Several bold lines in a row are a list or a table, not titles.
    if (!number && next && next.leaf === block.leaf && next.style.bold && Math.abs(next.size - size) < 0.3 && below < usual * 1.6) return 0;
    return spaced ? 2 : 1;
  }
  if (ends) return 0;
  const capitals = /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text) && letters(text).length > 3;
  if (capitals && spaced && below > usual * 1.1 && words <= 14 && block.lines.length <= 2) return 1.5;
  // A lone line in a font the text does not use, such as small capitals, above ordinary text.
  if (!style.bold && block.lines.length === 1 && style.font !== book.font && spaced && words <= 10 && next && next.leaf === block.leaf &&
    next.style.font === book.font && !next.marker && letters(text).length > 3 && /^\p{Lu}/u.test(text) && !isCentered(block.lines[0], block.leaf)) return 1.2;
  if (number && number.parts.length > 1 && spaced && words <= 16 && block.lines.length <= 2 && /^\p{Lu}/u.test(text.slice(number.length).trim())) return 1.5;
  return 0;
}

// Gives heading levels to the blocks. Returns the new list of blocks.
export function findHeadings(blocks, model, book) {
  blocks.forEach(prepare);
  const stats = {};
  let list = model.outline?.length ? matchOutline(blocks, model.outline, stats) : blocks;
  const known = (stats.matched || 0) >= 3 && stats.matched >= model.outline.length * 0.5;
  const total = list.reduce((sum, block) => sum + block.text.length, 0);
  // Tags that name headings are complete enough to say what is none.
  const tagged = list.filter(block => block.role).length >= 2;

  const styles = new Map();
  list.forEach((block, index) => {
    const key = styleKey(block);
    if (!styles.has(key)) styles.set(key, { key, size: block.size, bold: block.style.bold, italic: block.style.italic, levels: new Tally(), sure: 0, open: 0, length: 0, all: 0, depth: new Tally() });
    const style = styles.get(key);
    style.all += 1;
    style.length += block.text.length;
    if (block.sure) {
      style.sure += 1;
      style.levels.add(block.heading);
      return;
    }
    if (block.role) {
      block.weight = weigh(list, index, book) || 1;
      style.levels.add(block.role, 3);
    } else block.weight = tagged && block.tagged && block.size < book.size * 1.3 ? 0 : weigh(list, index, book);
    if (block.weight) style.open += 1;
  });

  // One heading of a kind can end with a full stop when the others do not.
  list.forEach((block, index) => {
    const style = styles.get(styleKey(block));
    if (block.sure || block.weight || !block.style.bold || book.bold || style.open + style.sure < 3 || style.open + style.sure < style.all * 0.75) return;
    if (!/[^.]\.$/.test(block.text) || block.lines.length > 1 || block.text.length > 80) return;
    block.text = block.text.slice(0, -1);
    block.weight = weigh(list, index, book);
    block.text += ".";
  });

  // Titles that open the book: only the largest line counts, the rest is the title page.
  const firstSure = list.find(block => block.sure)?.page ?? 3;
  const firstPages = new Set(list.filter(block => block.page <= Math.min(3, Math.max(2, firstSure - 1))).map(block => block.page));
  for (const page of firstPages) {
    const own = list.filter(block => block.page === page);
    const running = own.filter(block => block.lines.length > 2 && !block.weight).length;
    if (running > 1 || own.length < 3 || own.some(block => block.sure) || own.some(block => block.entry)) continue;
    const largest = Math.max(...own.map(block => block.size));
    if (model.pages.length < 4) continue;
    // A type that heads later pages too is no part of the title page.
    const later = block => list.some(other => other.page > page && !firstPages.has(other.page) && other.weight && styleKey(other) === styleKey(block));
    for (const block of own) if (block.size < largest * 0.97 && block.weight && !later(block)) block.weight = 0;
  }

  for (const block of list) {
    if (block.sure || !block.weight) continue;
    const style = styles.get(styleKey(block));
    const ratio = block.size / book.size;
    // A type that makes up much of the text is no heading type.
    if (!block.role && block.weight !== 2.5 && ratio < 1.3 && style.length > total * 0.15 && style.all > 6) block.weight = 0;
    else if (known && !block.role && block.weight !== 2.5) {
      const trusted = style.sure >= 2 && style.sure >= (style.sure + style.open) * 0.5;
      if (!trusted && (ratio < 1.15 || style.sure === 0 && ratio < 1.3 && !contentsTitle.test(block.text))) block.weight = 0;
    } else if (!block.role && block.weight < 2 && style.open < (block.weight > 1.1 && block.weight < 1.3 ? 3 : 2) && !readTitleNumber(block.text)) block.weight = 0;
    if (block.weight) block.candidate = true;
  }
  list = mergeTitles(list, book);
  setLevels(list, known, book);
  return list;
}

// A title over two lines, or a label such as "Chapter 2" with the title below it.
function mergeTitles(list, book) {
  const result = [];
  for (const block of list) {
    const before = result.at(-1);
    const both = before && (before.candidate || before.sure) && (block.candidate || block.sure) && before.page === block.page && !(before.sure && block.sure);
    if (both && before.leaf === block.leaf) {
      const gap = (block.lines[0].base - before.lines.at(-1).base) / Math.max(before.size, block.size);
      const above = before.tail || before;
      const alike = Math.abs(above.size - block.size) < above.size * (block.leaf.scanned ? 0.12 : 0.03) && above.style.bold === block.style.bold && above.style.font === block.style.font;
      const usual = book.leading.get(Math.round(block.size * 2) / 2) / block.size || 1.25;
      // A line that has no room for the next word goes on below, also with wide spacing.
      const lastLine = before.lines.at(-1);
      const first = block.lines[0];
      const word = width(first.box) * (/^\S+/.exec(block.text)?.[0].length || 1) / Math.max(1, textOf(first).length);
      const full = lastLine.limit - lastLine.box[2] < (isCentered(lastLine, lastLine.leaf) ? word / 2 : word) + block.size * 0.3;
      const label = titleLabel.test(before.text) || titleLabelFirst.test(before.text);
      if (gap > 0 && ((alike && gap < Math.max(1.45, Math.min(usual, 1.6) * 1.05, full ? 1.95 : 0) && !readTitleNumber(block.text) && !titleLabel.test(block.text) && !(before.sure && block.lines.length > 1)) || (label && gap < 6 && !titleLabel.test(block.text)))) {
        before.lines = [...before.lines, ...block.lines];
        before.sure ||= block.sure;
        before.candidate ||= block.candidate;
        before.heading ??= block.heading;
        before.role ??= block.role;
        before.weight = Math.max(before.weight || 0, block.weight || 0);
        prepare(before);
        before.tail = { size: block.size, style: block.style };
        continue;
      }
    }
    result.push(block);
  }
  return result;
}

function setLevels(list, known, book) {
  const open = list.filter(block => block.candidate && !block.sure);
  if (!open.length) return normalize(list);
  const ranks = [];
  const rankOf = block => {
    const capitals = !/\p{Ll}/u.test(block.text) && !block.style.bold;
    let rank = ranks.find(item => Math.abs(item.size - block.size) < block.size * (block.leaf.scanned ? 0.14 : 0.04) && item.bold === block.style.bold && item.italic === block.style.italic && item.capitals === capitals);
    if (!rank) ranks.push(rank = { size: block.size, bold: block.style.bold, italic: block.style.italic, capitals, levels: new Tally(), depths: new Tally(), count: 0, pages: new Set() });
    return rank;
  };
  for (const block of list) {
    if (!block.candidate && !block.sure) continue;
    const rank = rankOf(block);
    rank.count += 1;
    rank.pages.add(block.page);
    if (block.sure) rank.levels.add(block.heading);
    else if (block.role) rank.levels.add(block.role);
    const number = readTitleNumber(block.text);
    if (number) rank.depths.add(number.parts.length);
    block.rank = rank;
  }
  ranks.sort((a, b) => Math.abs(b.size - a.size) > 0.4 ? b.size - a.size : Number(b.bold) - Number(a.bold) || Number(b.capitals) - Number(a.capitals) || Number(a.italic) - Number(b.italic));
  // The title of the book is larger than everything else and stands there once.
  let level = 0;
  let previous = null;
  for (const [index, rank] of ranks.entries()) {
    const lone = index === 0 && rank.count === 1 && ranks.length > 1 && Math.min(...rank.pages) <= 2 && book.pages > 3;
    if (rank.levels.size) rank.level = rank.levels.top();
    else if (known || ranks.some(other => other.levels.size)) rank.level = previous ? Math.min(6, (previous.level || 1) + (ranks.slice(index + 1).some(other => other.levels.size && other.levels.top() <= previous.level) ? 0 : 1)) : 1;
    else rank.level = lone ? 1 : Math.min(6, level += 1);
    if (!lone) previous = rank;
  }
  if (!known) {
    // The depth of the numbers is surer than the size of the type.
    const numbered = ranks.filter(rank => rank.depths.total() >= Math.max(2, rank.count * 0.5) && !rank.levels.size);
    for (const rank of numbered) {
      const depth = rank.depths.top();
      const same = numbered.find(other => other !== rank && other.depths.top() === depth && other.level < rank.level);
      if (same) rank.level = same.level;
    }
  }
  for (const block of open) {
    block.heading = block.role || block.rank.level;
    const number = readTitleNumber(block.text);
    // One type for all levels: only the numbers tell them apart.
    if (!block.role && !block.rank.levels.size && number && block.rank.depths.size > 1) {
      const lowest = Math.min(...block.rank.depths.keys());
      block.heading = Math.min(6, block.rank.level + number.parts.length - lowest);
    }
    // Below "3.4 Title" a heading of the same type without a number is one step further down.
    if (!block.role && !block.rank.levels.size && !number && block.rank.depths.top() > 1 && block.rank.depths.total() > block.rank.count * 0.5) block.heading = Math.min(6, block.heading + 1);
  }
  return normalize(list);
}

// Levels without holes, starting at 1.
function normalize(list) {
  const used = [...new Set(list.filter(block => block.heading).map(block => block.heading))].sort((a, b) => a - b);
  for (const block of list) if (block.heading) block.heading = Math.min(6, used.indexOf(block.heading) + 1);
}
