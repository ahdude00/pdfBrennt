// Decides which blocks are headings, and of which level.
import { isCentered } from "./paragraphs.js";
import { describe, textOf } from "./segments.js";
import { captionStart, contentsTitle, endsFully, letters, noteWord, ornament, readTitleNumber, titleLabel, titleLabelFirst } from "./text.js";
import { holds, Tally, width } from "./util.js";

const blockText = block => block.lines.map(textOf).join(" ");
const styleKey = block => {
  const { bold, italic, font } = block.style;
  // Sizes in scans vary, so there they are put into wide steps.
  const step = block.leaf.scanned ? Math.round(Math.log(block.size / block.leaf.book.size) / 0.15) : Math.round(block.size * 2) / 2;
  return [step, bold ? "b" : "", italic ? "i" : "", font, block.centered && !bold ? "c" : ""].join("|");
};

function prepare(block) {
  block.text = blockText(block);
  block.size = Math.max(...block.lines.map(line => line.size));
  const styles = block.lines.map(describe);
  block.centered = block.lines.every(line => line.leaf && line.limit !== undefined && isCentered(line, line.leaf));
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

// Up to four bold lines in the middle, such as the name of a court, are one title.
function inTitleStack(blocks, index) {
  const alike = (a, b) => a && b && a.leaf === b.leaf && b.centered && b.style.bold && Math.abs(a.size - b.size) < 0.3 && b.lines[0].base - a.lines.at(-1).base < b.size * 1.9;
  if (!blocks[index].centered) return false;
  let [from, to] = [index, index];
  while (from > 0 && blocks[from - 1].centered && blocks[from - 1].style.bold && alike(blocks[from - 1], blocks[from])) from -= 1;
  while (alike(blocks[to], blocks[to + 1])) to += 1;
  return to > from && to - from < 4;
}

const isOption = /^[-–—]{1,2}[\p{L}\d]|[_<>{}|\\]|\p{L}\(\)|^\S+=/u;

// A bold word with its explanation further in below it, or one of several such words.
function isTerm(blocks, index) {
  const [block, next, after] = [blocks[index], blocks[index + 1], blocks[index + 2]];
  if (!next || next.leaf !== block.leaf || block.centered || next.style.bold || next.code) return false;
  // Where all text stands further in than the headings, the text beside them says nothing.
  const { frames } = block.leaf.book;
  const usual = frames?.length ? frames.reduce((best, frame) => frame.count > best.count ? frame : best).x0 : 0;
  const inset = line => line.box[0] - Math.max(usual, block.lines[0].box[0]) > block.size * 0.9;
  if (!next.lines.every(inset)) return false;
  return next.lines.length > 1 || (after?.leaf === block.leaf && after.style.bold && Math.abs(after.lines[0].box[0] - block.lines[0].box[0]) < block.size * 0.3);
}

// The first line of a box with text in it.
const heads = (frame, block) => holds(frame.box, block.lines[0].box) && frame.segments.reduce((sum, segment) => sum + textOf(segment).length, 0) > block.text.length + 40;

// Whether a block looks like a heading by its type and place alone. Returns a weight, 0 for no.
function weigh(blocks, index, book) {
  const block = blocks[index];
  const { text, style, size } = block;
  if (block.code || block.entry || block.note || block.caption || block.quiet) return 0;
  if (block.lines.length > 4 || text.length > 220 || !/\p{L}/u.test(text) || ornament.test(text)) return 0;
  if (captionStart.test(text) && size < book.size * 1.15) return 0;
  if (style.mono > 0.9 && !book.mono && size < book.size * 1.15) return 0;
  const ratio = size / book.size;
  if (ratio < 1.5 && (noteWord.test(text) || block.leaf.sheet?.frames?.some(frame => heads(frame, block)))) return 0;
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
  const capitals = /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text) && letters(text).length > 3;
  // "KARAR:" on a line of its own opens a part of a court paper.
  const ends = /[.,;:]$/.test(text) && !/^\p{Lu}(\.\p{Lu})+\.$/u.test(text) && !(number && /^\S+$/.test(text)) && !(capitals && words <= 6 && /[^:]:$/.test(text));
  const next = blocks[index + 1];
  if (/^\p{Ll}/u.test(text) || /[,;]$/.test(text)) return 0;
  if (isOption.test(text)) return 0;
  // Bold words far apart on one line are the head of a table.
  if (!number && block.lines[0].segments.some((segment, at, all) => at && segment.box[0] - all[at - 1].box[2] > size * 1.5)) return 0;
  // A sentence in bold type.
  if (!number && ((words > 14 || words > 9 && /\p{L}, \p{Ll}/u.test(text)) && !/\?$/.test(text) || /\p{Ll}[.!?] \p{Lu}/u.test(text))) return 0;
  if (style.bold && !book.bold) {
    if (ends && !(number && !/[:;,]$/.test(text))) return 0;
    if (!spaced && below < usual * 1.18 && !number && !inTitleStack(blocks, index)) return 0;
    if (!number && isTerm(blocks, index)) return 0;
    // Several bold lines in a row are a list or a table, not titles.
    const stacked = inTitleStack(blocks, index);
    if (!number && !stacked && next && next.leaf === block.leaf && next.style.bold && Math.abs(next.size - size) < 0.3 && below < usual * 1.6) return 0;
    return spaced ? 2 : 1;
  }
  if (ends) return 0;
  // In the middle of the line, apart from the text above and with text below it.
  if (block.centered && above > usual * 1.3 && below > usual * 1.12 && words <= 14 && letters(text).length > 3 && !/[=∑∫√]/.test(text) &&
    next?.leaf === block.leaf && !next.centered && !next.code && next.text.length > 60 && /^[\p{Lu}\p{N}"“«]/u.test(text)) return capitals ? 2 : 1.4;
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

  // One heading of a kind can end with a full stop or be the name of an option when the others are not.
  list.forEach((block, index) => {
    const style = styles.get(styleKey(block));
    if (block.sure || block.weight || !block.style.bold || book.bold || style.open + style.sure < 3 || style.open + style.sure < style.all * 0.75) return;
    if (block.lines.length > 1 || block.text.length > 80) return;
    const { text } = block;
    if (/[^.]\.$/.test(text)) block.text = text.slice(0, -1);
    else if (/^--?[\p{L}-]+$/u.test(text)) block.text = `X${text.replace(/-/g, "")}`;
    else return;
    block.weight = weigh(list, index, book);
    block.text = text;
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

  quietTitlePage(list, styleKey);
  chainNumbers(list);
  for (const block of list) {
    if (block.sure || !block.weight) continue;
    if (block.parent) {
      block.candidate = true;
      continue;
    }
    const style = styles.get(styleKey(block));
    const ratio = block.size / book.size;
    // A type that makes up much of the text is no heading type.
    if (!block.role && block.weight !== 2.5 && ratio < 1.3 && style.length > total * 0.15 && style.all > 6) block.weight = 0;
    else if (known && !block.role && block.weight !== 2.5) {
      const trusted = style.sure >= 2 && style.sure >= (style.sure + style.open) * 0.5;
      // Bookmarks can stop at the chapters. A bold type used for nothing but titles counts then.
      const own = style.bold && style.sure === 0 && block.weight >= 2 && style.open >= 3 && style.open >= style.all * 0.75;
      if (!trusted && !own && (ratio < 1.15 || style.sure === 0 && ratio < 1.3 && !contentsTitle.test(block.text))) block.weight = 0;
    } else if (!block.role && block.weight < 2 && style.open < (block.weight > 1.1 && block.weight < 1.3 ? 3 : 2) && !readTitleNumber(block.text)) block.weight = 0;
    if (block.weight) block.candidate = true;
  }
  list = mergeTitles(list, book);
  setLevels(list, known, book);
  return list;
}

// Names, places and dates under the title are no headings, although they are larger than the text.
function quietTitlePage(list, styleOf) {
  const first = list.filter(block => block.page <= 2 && !block.sure && block.weight);
  if (!first.length) return;
  const title = first.reduce((best, block) => block.size > best.size * 1.02 ? block : best);
  const own = list.filter(block => block.page === title.page);
  for (const block of own.slice(own.indexOf(title) + 1)) {
    if (block.lines.length > 2 && !block.weight) break;
    if (!block.weight) continue;
    if (block.sure || block.style.bold || readTitleNumber(block.text) || contentsTitle.test(block.text) || block.size > title.size * 0.98) break;
    if (list.some(other => other.page > title.page && other.weight && styleOf(other) === styleOf(block))) break;
    block.weight = 0;
  }
}

// 2.1.3.4 is a heading when 2.1.3 is one and 2.1.3.3 stands before it, in whatever type.
function chainNumbers(list) {
  const numbers = new Map();
  for (const block of list) {
    const number = readTitleNumber(block.text);
    if (!number || block.code || block.entry || block.note) continue;
    const key = number.parts.join(".");
    if (!block.sure && !block.weight) {
      const rest = block.text.trim().slice(number.length);
      const parent = numbers.get(number.parts.slice(0, -1).join("."));
      const last = Number(number.parts.at(-1));
      const before = last === 1 || numbers.has([...number.parts.slice(0, -1), last - 1].join("."));
      if (number.parts.length < 2 || !parent || !before || block.lines.length > 3 || block.text.length > 160 || !/^\p{Lu}/u.test(rest) || /[.;,:]$/.test(rest) || rest.split(/\s+/).length > 20) continue;
      if (block.style.mono > 0.9 && !block.leaf.book.mono) continue;
      block.weight = 2.2;
      block.parent = parent;
    }
    numbers.set(key, block);
  }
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
      if (gap > 0 && ((alike && gap < Math.max(1.45, Math.min(usual, 1.6) * 1.05, full ? 1.95 : 0) && (!readTitleNumber(block.text) || before.centered && block.centered && !readTitleNumber(before.text)) && !titleLabel.test(block.text) && !(before.sure && block.lines.length > 1)) || (label && gap < 6 && !titleLabel.test(block.text)))) {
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
  for (const block of list) if (block.parent && block.heading) block.heading = Math.min(6, (block.parent.heading || 1) + 1);
  const used = [...new Set(list.filter(block => block.heading).map(block => block.heading))].sort((a, b) => a - b);
  for (const block of list) if (block.heading) block.heading = Math.min(6, used.indexOf(block.heading) + 1);
}
