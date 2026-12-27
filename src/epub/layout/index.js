// Turns the pages of a PDF into the text of a book: finds columns, paragraphs, headings, lists,
// tables, notes and drawings. Input and result are described in the comments of buildBook.
import { auditBook } from "../audit.js";
import { findEntries, markContentsPages, readEntries } from "./contents.js";
import { claimCaptions, figureBlock, findFormulas, findMathFonts } from "./figures.js";
import { removeFurniture, removeRepeatedFigures, summarizeRemoved } from "./furniture.js";
import { findCutDrawings, sortGraphics } from "./graphics.js";
import { findHeadings } from "./headings.js";
import { buildLists } from "./lists.js";
import { attachBullets, codeLines, findCode, findLabelRows, findMarkers, findNoteMarks } from "./markers.js";
import { collectNotes, linkEndnotes, linkNotes } from "./notes.js";
import { jumps, readingOrder } from "./order.js";
import { absorbInline, continues, cutParagraphs, isCentered, measureBook, measureLeading, measureLimits } from "./paragraphs.js";
import { collectWords, makeRuns, runsText, withoutBold } from "./runs.js";
import { buildLines, describe, textOf } from "./segments.js";
import { prepareSheet, readTags, slantedSegments } from "./sheet.js";
import { hasLooseTable, joinTables, rowsOf, tableFromFrame, tableFromGrid, tablesFromAlignment, tablesFromRules } from "./tables.js";
import { letters, lower, ornament, startsLower } from "./text.js";
import { centerY, holds, overlapX, overlapY, Tally, union, unionAll } from "./util.js";

const stopWords = {
  tr: ["ve", "bir", "bu", "için", "ile", "olarak", "olan", "da", "de", "daha", "çok", "gibi"],
  en: ["the", "and", "of", "to", "in", "is", "that", "for", "with", "are", "this", "be"],
  de: ["der", "die", "und", "das", "ist", "nicht", "mit", "den", "ein", "eine", "zu", "von"],
  fr: ["le", "la", "les", "et", "des", "est", "dans", "une", "que", "pour", "du", "qui"],
  es: ["el", "la", "los", "que", "del", "una", "por", "con", "para", "las", "en", "y"],
  it: ["il", "di", "che", "per", "una", "sono", "con", "del", "della", "non", "gli", "un"],
};

function guessLanguage(sheets) {
  const counts = new Tally();
  let words = 0;
  const lists = Object.entries(stopWords).map(([language, list]) => [language, new Set(list)]);
  for (const { segments } of sheets.slice(0, 60)) {
    for (const segment of segments) {
      for (const word of textOf(segment).toLowerCase().match(/\p{L}+/gu) || []) {
        words += 1;
        for (const [language, list] of lists) if (list.has(word)) counts.add(language);
        if (/[ğış]/.test(word)) counts.add("tr", 0.6);
      }
    }
  }
  const best = counts.top();
  return best && counts.get(best) > words * 0.06 ? best : null;
}

function measureType(sheets) {
  const sizes = new Tally();
  const colors = new Tally();
  const fonts = new Tally();
  let mono = 0;
  let bold = 0;
  let total = 0;
  for (const { segments, scanned } of sheets) {
    for (const segment of segments) {
      for (const item of segment.items) {
        const count = item.text.replace(/\s/g, "").length;
        sizes.add(Math.round((scanned ? segment.size : item.size) * 5) / 5, count);
        colors.add(item.color, count);
        fonts.add(item.font, count);
        total += count;
        if (item.mono) mono += count;
        if (item.bold) bold += count;
      }
    }
  }
  // Neighbouring sizes count together, because scans and some programs vary a little.
  let size = 10;
  let most = 0;
  for (const value of sizes.keys()) {
    let sum = 0;
    for (const [other, count] of sizes) if (Math.abs(other - value) <= value * 0.03) sum += count;
    if (sum > most || (sum === most && sizes.get(value) > sizes.get(size))) [size, most] = [value, sum];
  }
  return { size, font: fonts.top(), color: colors.top(), mono: mono > total * 0.6, bold: bold > total * 0.6 };
}

// The graphics, tables, captions and formulas of a page take their text; the rest is running text.
function sortPage(sheet, book, fonts) {
  const { page, segments } = sheet;
  const { size } = book;
  const slanted = slantedSegments(sheet.slanted);
  const sorted = sortGraphics(page, [...segments, ...slanted], size);
  sheet.rules = sorted.rules;
  sheet.bullets = sorted.bullets;
  sheet.frames = sorted.frames;
  sheet.slantedLeft = slanted.filter(segment => !segment.used);
  sheet.tables = [];
  sheet.drawings = [];
  if (sorted.unsureStrokes) sheet.uncertain.push({ page: page.number, kind: "strike", detail: "a line through letters" });
  if (sorted.unclear) sheet.uncertain.push({ page: page.number, kind: "table", detail: "lines without clear cells" });
  sheet.bands = [];
  for (const found of sorted.grids) {
    // One painted row is a stripe in a table whose other rows are not painted.
    const single = found.grid.rows === 1 && found.grid.columns > 1;
    if (single) {
      for (const cell of found.grid.cells) for (const segment of cell.segments) segment.used = null;
      sheet.bands.push(found.box);
      continue;
    }
    const table = tableFromGrid(found, size, page.number);
    if (table) {
      sheet.tables.push(table);
      continue;
    }
    // One column: a frame around text, or a table whose columns have no lines between them.
    const inside = found.grid.cells.flatMap(cell => cell.segments);
    inside.forEach(segment => { segment.used = null; });
    sorted.frames.push({ box: found.box, items: found.items, segments: inside });
  }
  for (const frame of sorted.frames) {
    const table = tableFromFrame(frame, size, page.number);
    if (!table) continue;
    frame.segments.forEach(segment => { segment.used = "table"; });
    sheet.tables.push(table);
  }
  for (const figure of sorted.figures) {
    figure.type = "drawing";
    sheet.drawings.push(figure);
  }
  sheet.fonts = fonts;
}

function finishPage(sheet, book) {
  const { page, segments } = sheet;
  const { size } = book;
  if (!sheet.scanned) {
    const { formulas, inline } = findFormulas(segments, sheet.rules, sheet.fonts, size);
    sheet.drawings.push(...formulas);
    if (inline.length) sheet.uncertain.push({ page: page.number, kind: "formula", detail: "inline" });
  }
  if (!segments.some(segment => /(?:[.…·]\s?){6,}/.test(textOf(segment)))) {
    const { tables, used } = tablesFromRules(sheet.rules.filter(rule => !rule.used), segments, { size, page: page.number });
    sheet.tables.push(...tables);
    sheet.rules = sheet.rules.filter(rule => !used.has(rule));
    if (!sheet.contents) sheet.tables.push(...tablesFromAlignment(segments, { size, page: page.number, bands: sheet.bands }));
  }
  // Text right above or below a table in a scan often is the rest of a cell.
  const frayed = () => rowsOf(segments.filter(segment => !segment.used)).some(row => sheet.tables.some(({ box }) => overlapX(row.box, box) > 0 && -overlapY(row.box, box) < size * 0.9 &&
    (row.segments.length > 1 || startsLower(textOf(row.segments[0])))));
  if (sheet.scanned && !sheet.contents && (hasLooseTable(segments, size) || frayed())) sheet.uncertain.push({ page: page.number, kind: "table", detail: "columns in a scan" });
  sheet.figures = [...sheet.drawings, ...sheet.tables];
  claimCaptions(sheet.figures, segments, size);
}

// Lines of a page in reading order, as leaves: stretches that are read from top to bottom.
function makeLeaves(sheet, book) {
  const { page, figures } = sheet;
  const free = sheet.segments.filter(segment => !segment.used);
  for (const segment of free) segment.bold = describe(segment).bold;
  const parts = [
    ...free.map(segment => ({ box: segment.box, base: segment.base, size: segment.size, bold: segment.bold, mono: !book.mono && describe(segment).mono > 0.8, text: textOf(segment), segment })),
    ...figures.map(figure => ({ box: figure.caption ? unionAll([figure.box, ...figure.caption.flat().map(segment => segment.box)]) : figure.box, figure })),
  ];
  let ordered = readingOrder(parts, book.size);
  ordered = orderByTags(sheet, ordered) || ordered;
  const leaves = ordered.map(({ parts: own, aside, single }) => {
    const lines = buildLines(own.filter(part => part.segment).map(part => part.segment));
    const leaf = { page: page.number, lines, figures: own.filter(part => part.figure).map(part => part.figure), aside: !!aside, single: !!single, scanned: sheet.scanned, sheet, book };
    for (const line of lines) {
      line.page = page.number;
      line.leaf = leaf;
    }
    return leaf;
  });
  // Text of columns that end at the column to their right cannot be wider than that.
  for (const leaf of leaves) {
    if (!leaf.lines.length) continue;
    const box = unionAll(leaf.lines.map(line => line.box));
    leaf.wall = Math.min(page.width, ...leaves.filter(other => other !== leaf && other.lines.length).map(other => unionAll(other.lines.map(line => line.box)))
      .filter(other => other[0] > box[2] - 1 && Math.min(other[3], box[3]) > Math.max(other[1], box[1])).map(other => other[0]));
  }
  if (ordered.some(({ parts: own }) => jumps(own.filter(part => part.segment)) > 0)) sheet.uncertain.push({ page: page.number, kind: "order", detail: "" });
  return leaves;
}

// The tags give the order when they cover the page and go on evenly. Otherwise the geometry stays.
function orderByTags(sheet, ordered) {
  const { tags } = sheet;
  if (!tags?.size) return null;
  const places = new Map();
  let covered = 0;
  let total = 0;
  const parts = ordered.flatMap(leaf => leaf.parts);
  for (const part of parts) {
    const items = part.segment ? part.segment.items : part.figure.items || part.figure.rows.flat().flatMap(cell => cell.lines).flatMap(line => line.items);
    const found = [...items, ...(part.figure?.segments || []).flatMap(segment => segment.items)].map(item => tags.get(item.mark)?.index).filter(index => index !== undefined);
    const weight = part.segment ? textOf(part.segment).length : 0;
    total += weight;
    if (!found.length) continue;
    covered += weight;
    places.set(part, Math.min(...found));
  }
  if (!total || covered < total * 0.9) return null;
  const texts = parts.filter(part => part.segment && places.has(part));
  let against = 0;
  for (let index = 1; index < texts.length; index += 1) if (places.get(texts[index]) < places.get(texts[index - 1]) - 0.5) against += 1;
  if (against <= Math.max(0, texts.length * 0.01)) return null;
  // Sorted by the tags, the text has to run down the page with few jumps.
  const sorted = [...texts].sort((a, b) => places.get(a) - places.get(b) || a.base - b.base || a.box[0] - b.box[0]);
  const leaves = [];
  for (const part of sorted) {
    const last = leaves.at(-1);
    const before = last?.parts.at(-1);
    const same = before && part.base > before.base - part.size * 0.5 && (overlapX(last.box, part.box) > 0 || Math.abs(part.base - before.base) < part.size * 0.5);
    if (same) {
      last.parts.push(part);
      last.box = union(last.box, part.box);
    } else leaves.push({ parts: [part], box: [...part.box] });
  }
  if (leaves.length > Math.max(4, ordered.length * 2 + 1)) return null;
  for (const part of parts) {
    if (texts.includes(part)) continue;
    const place = places.get(part);
    const home = (place !== undefined && leaves.findLast(leaf => places.get(leaf.parts[0]) < place)) ||
      leaves.find(leaf => holds(leaf.box, part.box)) || leaves.at(-1);
    home.parts.push(part);
  }
  return leaves;
}

// Large first letters that reach over several lines go back to their word.
function joinDropCaps(leaf, book) {
  const { lines } = leaf;
  for (let index = 0; index < lines.length; index += 1) {
    const cap = lines[index];
    const text = textOf(cap);
    if (cap.size < book.size * 1.7 || [...text.replace(/["“”'‘’«»—–-]/g, "")].length > 2 || !/^\W*\p{L}/u.test(text)) continue;
    const beside = lines.filter(line => line !== cap && line.box[0] > cap.box[0] && line.box[0] < cap.box[2] + book.size * 1.5 &&
      line.base > cap.box[1] && line.base < cap.base + book.size * 0.6 && line.size < cap.size * 0.6);
    if (beside.length < 1 || (beside.length < 2 && cap.size < book.size * 2)) continue;
    const first = beside.reduce((top, line) => line.base < top.base ? line : top);
    const letter = cap.items.map(item => ({ ...item, box: [first.box[0] - 1, first.box[1], first.box[0], first.box[3]], base: first.base, size: first.size, bold: first.items[0].bold, chars: null, color: first.items[0].color }));
    first.items = [...letter, ...first.items];
    first.text = undefined;
    first.dropCap = true;
    if (isOwnWord(text, textOf({ items: first.items.slice(letter.length) }), book)) letter.at(-1).text += " ";
    for (const line of beside) line.besideCap = true;
    lines.splice(index, 1);
    index -= 1;
  }
}

// "A long" or "O adam": whether the large letter is a word of its own. The rest of the text knows.
function isOwnWord(cap, rest, { words, language }) {
  const letter = lower(cap.replace(/[^\p{L}]/gu, ""), language);
  const next = lower(/^\p{L}+/u.exec(rest)?.[0] || "", language);
  if (!/^[aiouyeéàó]$/.test(letter) || !next) return false;
  const [alone, joined] = [words.get(next) || 0, words.get(letter + next) || 0];
  return alone > joined && (words.get(letter) || 0) > 0;
}

const isFloat = node => node.kind === "figure" && node.figure.type !== "formula";

function placeFigures(leaf, blocks, nodes) {
  const own = blocks.map(block => ({ kind: "text", block, top: block.lines[0].box[1], leaf }));
  for (const figure of [...leaf.figures].sort((a, b) => a.box[1] - b.box[1])) {
    const node = { kind: figure.type === "table" ? "table" : "figure", figure, top: figure.box[1], leaf };
    const { size } = leaf.book;
    node.beside = leaf.lines.some(line => overlapY(line.box, figure.box) > line.size * 0.5 && overlapX(line.box, figure.box) <= 0);
    let at = own.length;
    while (at > 0 && own[at - 1].top > node.top - (own[at - 1].kind === "text" ? size * 0.4 : 0)) at -= 1;
    // A small picture in a line follows the paragraph of that line.
    if (figure.inline) at = own.findIndex(other => other.block?.lines.includes(figure.inline)) + 1 || at;
    own.splice(at, 0, node);
  }
  nodes.push(...own);
}

/**
 * model: the pages as extract.js reads them, { title, author, language, outline, fonts, images, pages }.
 * Returns { title, author, language, blocks, report }. Blocks are heading, paragraph, list, code,
 * table, image, drawing, note and break; their texts are runs of one type each.
 */
export function buildBook(model) {
  const sheets = model.pages.map(prepareSheet);
  const book = { pages: sheets.length, leading: new Map(), ...measureType(sheets) };
  // Programs often write their own default language into the file, so the text itself decides.
  book.language = guessLanguage(sheets) || model.language;
  const uncertain = [];
  const fonts = findMathFonts(model.fonts);
  for (const sheet of sheets) {
    sheet.tags = readTags(sheet.source.structure);
    sortPage(sheet, book, fonts);
  }
  const removed = removeFurniture(sheets, book.size);
  const withFigures = sheets.map(sheet => ({ page: sheet.page, figures: sheet.drawings, sheet }));
  removeRepeatedFigures(withFigures);
  for (const { sheet, repeated } of withFigures) {
    for (const figure of repeated || []) {
      const text = figure.segments.map(textOf).join(" ");
      if (text) removed.push({ page: sheet.page.number, text, key: letters(text), number: false });
    }
  }
  markContentsPages(sheets, rowsOf);
  for (const page of findCutDrawings(sheets)) uncertain.push({ page, kind: "drawing", detail: "cut at the page edge" });
  for (const sheet of sheets) finishPage(sheet, book);
  let leaves = sheets.flatMap(sheet => makeLeaves(sheet, book));

  book.leading = measureLeading(leaves);
  book.words = collectWords(leaves.flatMap(leaf => leaf.lines), book.language);
  Object.assign(book, measureBook(leaves, book.size));
  const links = new Map(sheets.map(sheet => [sheet.page.number, sheet.page.links || []]));
  book.linksOf = page => links.get(page) || [];
  for (const leaf of leaves) {
    joinDropCaps(leaf, book);
    const left = attachBullets(leaf.lines, leaf.sheet.bullets);
    leaf.sheet.bullets = left;
    absorbInline(leaf);
    measureLimits(leaf, leaf.sheet.figures.filter(figure => !figure.inline).map(figure => figure.box), book);
  }
  leaves = findEntries(leaves);
  for (const leaf of leaves) {
    if (leaf.entries) continue;
    findCode(leaf, book);
    findNoteMarks(leaf, leaf.sheet.rules, book, leaf.sheet.page);
  }
  findMarkers(leaves);
  leaves.filter(leaf => !leaf.entries).forEach(findLabelRows);
  book.words = collectWords(leaves.flatMap(leaf => leaf.lines), book.language);

  // Paragraphs of every leaf, with figures, rules and entries in their place.
  let nodes = [];
  for (const leaf of leaves) {
    const own = [];
    const entries = leaf.entries ? readEntries(leaf) : [];
    if (leaf.entries) leaf.lines = [];
    markStops(leaf);
    placeFigures(leaf, cutParagraphs(leaf, book), own);
    if (entries.length) own.push({ kind: "entries", entries, mode: leaf.entries, leaf });
    if (leaf.aside) placeAsides(nodes, own, leaf);
    else nodes.push(...own);
  }
  for (const node of nodes) if (node.kind === "text") readRole(node.block);

  const blocks = nodes.filter(node => node.kind === "text").map(node => node.block);
  blocks.forEach(block => {
    block.note = block.lines[0].noteMark || block.lines[0].noteZone;
  });
  nodes.forEach((node, index) => {
    node.at = index;
    if (node.block) node.block.at = index;
  });
  const found = findHeadings(blocks, model, book);
  const seen = new Tally();
  nodes = [...nodes.filter(node => node.kind !== "text"), ...found.map(block => {
    // The rest of a paragraph whose first line became a heading follows that heading.
    const at = block.at + seen.add(block.at).get(block.at) * 0.001;
    return { kind: "text", block, leaf: block.leaf, at };
  })].sort((a, b) => a.at - b.at);

  nodes = joinNodes(nodes, book, removed);
  placeSlanted(sheets, nodes, book);
  return assemble({ model, sheets, nodes, book, removed, uncertain });
}

// Text at an angle that belongs to no drawing follows the page it stands on.
function placeSlanted(sheets, nodes, book) {
  for (const sheet of sheets) {
    const page = sheet.page.number;
    for (const segment of sheet.slantedLeft) {
      const line = { ...segment, base: segment.box[3], page, segments: [segment], start: segment.box[0], limit: segment.box[2], slanted: true };
      const leaf = { page, lines: [line], figures: [], sheet, book, x0: segment.box[0], x1: segment.box[2], aside: true };
      line.leaf = leaf;
      const at = nodes.findLastIndex(node => node.leaf.page <= page);
      nodes.splice(at + 1, 0, { kind: "text", leaf, block: { lines: [line], leaf, page } });
    }
  }
}

// A figure across the column between two lines ends the paragraph there; it may go on below.
function markStops(leaf) {
  leaf.stops = new Set();
  leaf.lines.forEach((line, index) => {
    const above = leaf.lines[index - 1];
    if (!above) return;
    const between = leaf.figures.some(({ box, inline }) => !inline && centerY(box) > above.base - above.size * 0.5 && centerY(box) < line.base && overlapX(box, [leaf.x0, 0, leaf.x1, 0]) > 0 &&
      box[1] > above.base - above.size && box[3] < line.base);
    if (leaf.single || line.label || between || (line.noteZone && !above.noteZone && !above.noteMark) || line.noteMark || line.underRule) leaf.stops.add(index);
  });
}

// Notes in the margin follow the paragraph they stand beside.
function placeAsides(nodes, own, leaf) {
  for (const node of own) {
    const top = node.kind === "text" ? node.block.lines[0].base : node.top;
    let at = nodes.length - 1;
    while (at >= 0 && nodes[at].leaf.page === leaf.page && (nodes[at].leaf.aside || (nodes[at].kind === "text" ? nodes[at].block.lines[0].box[1] : nodes[at].top) > top)) at -= 1;
    if (nodes[at]?.leaf.page !== leaf.page) at = -1;
    while (at >= 0 && nodes[at + 1]?.leaf.aside && nodes[at + 1].leaf.page === leaf.page) at += 1;
    if (at < 0) nodes.push(node);
    else nodes.splice(at + 1, 0, node);
  }
}

// What the tags say about a paragraph: heading, and which one.
function readRole(block) {
  const { tags } = block.leaf.sheet;
  if (!tags?.size) return;
  const levels = new Tally();
  let total = 0;
  for (const line of block.lines) {
    for (const item of line.items) {
      const place = tags.get(item.mark);
      const count = item.text.trim().length;
      total += count;
      if (place) levels.add(place.heading, count);
    }
  }
  block.tagged = levels.total() > total * 0.8;
  const level = levels.top();
  if (level && levels.get(level) > total * 0.8 && block.lines.length <= 4) block.role = level;
}

// Joins what a column, page or figure has cut in two.
function joinNodes(nodes, book, removed) {
  const result = [];
  let open = null;
  let parked = null; // a paragraph that stopped in the middle, with small text after it
  let lastTable = null;
  for (const node of nodes) {
    if (node.leaf.aside) {
      result.push(node);
      continue;
    }
    if (node.kind === "text") {
      const { block } = node;
      const before = open?.block;
      if (block.note) {
        result.push(node);
        continue;
      }
      lastTable = null;
      if (block.heading) {
        result.push(node);
        open = null;
        parked = null;
        continue;
      }
      if (block.code) {
        const last = result.at(-1);
        const previous = last?.block?.note ? open : last;
        if (previous?.kind === "text" && previous.block.code && previous.leaf !== node.leaf) previous.block.lines.push(...block.lines);
        else {
          result.push(node);
          open = node;
        }
        continue;
      }
      const line = before?.lines.at(-1);
      if (before && !before.code && !block.marker && !block.lines[0].marker && !block.lines[0].label && (before.leaf !== block.leaf || open.stopped) && !before.leaf.single && !block.leaf.single &&
        continues(line, block.lines[0], { leaf: line.leaf, nextLeaf: block.leaf, after: block.lines[1], book })) {
        before.lines.push(...block.lines);
        open.stopped = false;
        continue;
      }
      // Sources and remarks below a table or picture stand between two halves of a paragraph.
      const small = block.lines[0].size < book.size * 0.93;
      if (parked && !small) {
        const { block: first } = parked.node;
        const last = first.lines.at(-1);
        if (!block.marker && !block.lines[0].marker && !block.lines[0].label && (first.leaf !== block.leaf || parked.stopped) && startsLower(textOf(block.lines[0])) &&
          continues(last, block.lines[0], { leaf: last.leaf, nextLeaf: block.leaf, after: block.lines[1], book })) {
          first.lines.push(...block.lines);
          open = parked.node;
          parked = null;
          continue;
        }
        parked = null;
      } else if (small && before && !before.code && before.lines[0].size >= book.size * 0.93) parked = { node: open, stopped: open.stopped };
      result.push(node);
      open = node;
      continue;
    }
    if (node.kind === "table") {
      const table = node.figure;
      const previous = lastTable?.figure;
      if (previous && table.page === (previous.lastPage || previous.page) + 1 && !table.caption) {
        const repeated = joinTables(previous, table, book.size);
        if (repeated) {
          if (repeated.length) removed.push({ page: table.page, text: repeated.join(" "), key: `|${repeated.join("|")}`, number: false, table: true });
          node.joined = true;
          if (open) open.stopped = true;
          continue;
        }
      }
      lastTable = node;
      if (open) open.stopped = true;
      result.push(node);
      continue;
    }
    if (node.kind === "figure") {
      if (isFloat(node)) {
        if (open) open.stopped = true;
      } else open = null;
      if (node.figure.type !== "formula") lastTable = null;
      result.push(node);
      continue;
    }
    open = null;
    lastTable = null;
    result.push(node);
  }
  return result;
}

function assemble({ model, sheets, nodes, book, removed, uncertain }) {
  const out = [];
  const headings = [];
  let tables = 0;
  let drawings = 0;
  const cellRuns = lines => makeRuns(lines, book, {});
  const captionRuns = figure => figure.caption ? makeRuns(figure.caption.map(row => buildLines(row)[0]), book, { page: figure.page || figure.sheetPage }) : null;
  const columnWidth = leaf => {
    const frame = book.frames.length ? book.frames.reduce((best, item) => item.count > best.count ? item : best) : null;
    const own = leaf.lines.length > 5 ? leaf.x1 - leaf.x0 : 0;
    return Math.max(own, own && leaf.wall < leaf.sheet.page.width ? 0 : frame ? frame.x1 - frame.x0 : leaf.sheet.page.width * 0.8);
  };
  const notes = collectNotes(nodes, book);
  for (const node of nodes) {
    const { leaf } = node;
    if (node.kind === "text") {
      const { block } = node;
      const page = block.lines[0].page;
      if (block.heading) {
        const runs = withoutBold(makeRuns(block.lines, book, {}), ["color", "underline"]);
        if (!runs.length) continue;
        const heading = { type: "heading", level: block.heading, runs, page, id: `h${headings.length + 1}` };
        headings.push({ heading, page, top: block.lines[0].box[1], key: letters(runsText(runs)) });
        out.push(heading);
        continue;
      }
      if (block.noteBlock) {
        out.push(block.noteBlock);
        continue;
      }
      if (block.code) {
        const lines = codeLines(block.lines);
        if (lines.some(line => line.trim())) out.push({ type: "code", lines, page });
        continue;
      }
      const text = block.lines.map(textOf).join(" ");
      if (ornament.test(text) && !block.lines[0].marker && isCentered(block.lines[0], block.lines[0].leaf)) {
        out.push({ type: "break", page, text });
        continue;
      }
      const marker = block.lines[0].marker;
      if (marker) {
        const runs = makeRuns(block.lines, book, { skip: marker.count });
        out.push({ type: "item", marker, runs, left: block.lines[0].markerLeft, textLeft: block.lines[0].textLeft, page, leaf, size: block.lines[0].size });
        continue;
      }
      const runs = makeRuns(block.lines, book, {});
      if (!runs.length) continue;
      const paragraph = { type: "paragraph", runs, page };
      if (leaf.book === book) Object.defineProperty(paragraph, "lines", { value: block.lines, configurable: true });
      const align = alignment(block);
      if (align) paragraph.align = align;
      out.push(paragraph);
    } else if (node.kind === "table") {
      const { figure: table } = node;
      const rows = table.rows.map(row => row.map(cell => ({ runs: cellRuns(cell.lines), header: !!cell.header, colSpan: cell.colSpan, rowSpan: cell.rowSpan })))
        .map(row => row.map(cell => cell.header ? { ...cell, runs: withoutBold(cell.runs) } : cell));
      tables += 1;
      const caption = captionRuns({ ...table, page: table.page });
      out.push({ type: "table", rows: rows.filter(row => row.length), ...(caption ? { caption } : {}), page: table.page });
    } else if (node.kind === "figure") {
      const { figure } = node;
      const { sheet } = leaf;
      const caption = captionRuns({ ...figure, sheetPage: sheet.page.number });
      const block = figureBlock(figure, sheet, columnWidth(leaf), caption);
      if (block.type === "drawing") drawings += 1;
      if (node.beside) block.beside = true;
      out.push(block);
    } else if (node.kind === "entries") out.push({ type: "entries", node, page: leaf.page });
  }

  const target = findTargets(headings);
  const blocks = buildLists(out, book).flatMap(block => block.type === "entries" ? entryList(block, headings, target, book, removed) : [block]);
  linkNotes(blocks, notes);
  linkEndnotes(blocks);
  finishRuns(blocks, target);
  for (const sheet of sheets) {
    for (const entry of sheet.uncertain) uncertain.push(entry);
    const { number } = sheet.page;
    if (sheet.scanned) uncertain.push({ page: number, kind: "ocr", detail: "text layer" });
    if (sheet.photoOnly) uncertain.push({ page: number, kind: "scan", detail: "no text" });
    if (sheet.source.items.some(item => item.type === "text" && !item.invisible && item.text.includes("\ufffd"))) uncertain.push({ page: number, kind: "font", detail: "letters without Unicode" });
    const slanted = sheet.slantedLeft.map(textOf).filter(Boolean);
    if (slanted.length) uncertain.push({ page: number, kind: "rotated", detail: slanted.join(" ").slice(0, 80) });
  }
  const finished = {
    title: model.title || titleFrom(headings, model), author: model.author, language: book.language, blocks,
    report: { pages: model.pages.length, words: null, removed: summarizeRemoved(removed), images: null, drawings, tables, uncertain },
  };
  const { words, images } = auditBook(model, finished);
  Object.assign(finished.report, { words, images });
  return finished;
}

const titleFrom = (headings, model) => headings.length && headings[0].page <= 2 && model.pages.length > 1 ? runsText(headings[0].heading.runs) : null;

function alignment(block) {
  const { lines } = block;
  const narrow = lines.length > 2 || lines.some(line => line.box[2] - line.box[0] < (line.leaf.x1 - line.leaf.x0) * 0.8);
  if (narrow && lines.every(line => isCentered(line, line.leaf))) return "center";
  const right = lines.every(line => {
    const { leaf } = line;
    return line.limit - line.box[2] < line.size * 0.4 && line.box[0] - line.start > (leaf.x1 - leaf.x0) * 0.35;
  });
  return right ? "right" : null;
}

// Finds the heading a link inside the PDF leads to.
function findTargets(headings) {
  return (page, y) => {
    let before = null;
    for (const item of headings) {
      if (item.page > page) break;
      if (item.page === page) {
        if (y === null || y === undefined) return item.heading.id;
        if (item.top >= y - 6) return item.top - y < 40 || !before ? item.heading.id : before.heading.id;
      }
      before = item;
    }
    return before?.heading.id ?? null;
  };
}

// The printed contents become a list of links, without dots and page numbers.
function entryList({ node }, headings, target, book, removed) {
  const { leaf, entries, mode } = node;
  const items = [];
  const stack = [{ depth: -1, items }];
  const used = new Set();
  for (const entry of entries) {
    const runs = makeRuns(entry.lines, book, {});
    const text = stripLeader(runs, mode === "contents" ? entry.number : null);
    if (!text) continue;
    if (mode === "contents" && entry.number) removed.push({ page: leaf.page, text: entry.number, key: "#", number: true, contents: true });
    const key = letters(runsText(runs));
    if (mode === "contents") {
      const match = headings.find(item => !used.has(item) && item.key === key) || headings.find(item => item.key === key) ||
        headings.find(item => key.length > 6 && (item.key.endsWith(key) || key.endsWith(item.key) && item.key.length > 6));
      if (match) used.add(match);
      const link = runs.find(run => run.link?.page)?.link;
      const id = match?.heading.id ?? (link ? target(link.page, link.y) : null);
      if (id) runs.splice(0, runs.length, { text: runsText(runs), target: id });
      else for (const run of runs) delete run.bold;
    }
    while (stack.at(-1).depth >= entry.depth) stack.pop();
    const parent = stack.at(-1);
    const item = { runs };
    if (parent.item) {
      parent.item.children ||= { ordered: false, items: [] };
      parent.item.children.items.push(item);
    } else items.push(item);
    stack.push({ depth: entry.depth, item });
  }
  return items.length ? [{ type: "list", ordered: false, items, page: leaf.page }] : [];
}

const dotted = /\s*(?:[.…·‧_]\s*){3,}/u;

function stripLeader(runs, number) {
  if (number) {
    let rest = [...number].length;
    while (rest && runs.length) {
      const last = runs.at(-1);
      last.text = last.text.trimEnd();
      const cut = Math.min(rest, last.text.length);
      last.text = last.text.slice(0, last.text.length - cut);
      rest -= cut;
      if (!last.text.trim()) runs.pop();
      if (!cut && !last.text) continue;
    }
  }
  // The dots can be spread over several runs.
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    run.text = run.text.replace(dotted, " ");
    if (/^[\s.…·‧_]*$/u.test(run.text)) {
      if (index === runs.length - 1) runs.splice(index, 1);
      else run.text = " ";
    } else if (index === runs.length - 1) run.text = run.text.replace(/[\s.…·‧_]+$/u, match => /^\.$/.test(match) ? match : "");
  }
  return runsText(runs).trim();
}

function finishRuns(blocks, target) {
  const visit = runs => {
    for (const run of runs || []) {
      const { link } = run;
      delete run.link;
      if (!link || run.note || run.target) continue;
      if (link.url) run.href = link.url;
      else if (link.page) {
        const id = target(link.page, link.y);
        if (id) run.target = id;
      }
    }
  };
  const visitList = list => list.items.forEach(item => {
    visit(item.runs);
    if (item.children) visitList(item.children);
  });
  for (const block of blocks) {
    visit(block.runs);
    visit(block.caption);
    if (block.type === "list") visitList(block);
    if (block.type === "table") for (const cell of block.rows.flat()) visit(cell.runs);
  }
}

