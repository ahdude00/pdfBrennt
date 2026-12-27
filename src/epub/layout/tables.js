// Builds tables: from painted grids, from tables with only a few lines, and from columns of
// short text without any lines when the signs are strong.
import { gridRows } from "./grid.js";
import { standSideBySide } from "./order.js";
import { buildLines, describe, textOf } from "./segments.js";
import { readLines } from "./shapes.js";
import { captionStart, endsSentence, leader, startsLower } from "./text.js";
import { centerY, clusterValues, holds, median, unionAll, width } from "./util.js";

const numeric = text => /^[^\p{L}]*\p{N}[^\p{L}]*\p{L}{0,2}\W*$/u.test(text) || /^[-–—−*.]+$/.test(text);

export function rowsOf(segments) {
  const rows = [];
  for (const segment of [...segments].sort((a, b) => a.base - b.base)) {
    const row = rows.at(-1);
    if (row && segment.base - row.base < Math.max(row.size, segment.size) * 0.4) {
      row.segments.push(segment);
      if (segment.size > row.size) [row.size, row.base] = [segment.size, segment.base];
    } else rows.push({ base: segment.base, size: segment.size, segments: [segment] });
  }
  for (const row of rows) {
    row.segments.sort((a, b) => a.box[0] - b.box[0]);
    row.box = unionAll(row.segments.map(segment => segment.box));
  }
  return rows;
}

function markHeads(table) {
  const { rows } = table;
  if (rows.length < 2) return;
  const filled = row => row.filter(cell => cell.lines.length);
  const isBold = row => filled(row).length > 0 && filled(row).every(cell => cell.lines.every(line => describe(line).bold));
  const paint = row => row.length && row.every(cell => cell.fill && cell.fill === row[0].fill) ? row[0].fill : null;
  const numbers = row => filled(row).filter(cell => numeric(cell.lines.map(textOf).join(" "))).length;
  const words = row => filled(row).length - numbers(row);
  let heads = 0;
  while (heads < Math.min(3, rows.length - 1)) {
    const row = rows[heads];
    const below = rows.slice(heads + 1);
    const boldHead = isBold(row) && !below.every(isBold);
    const paintedHead = paint(row) && below.filter(other => paint(other) === paint(row)).length < below.length * 0.34;
    const wordHead = heads === 0 && !numbers(row) && words(row) >= row.length * 0.6 && filled(row).length > 1 && below.length > 1 &&
      below.filter(other => numbers(other) > 0).length >= below.length * 0.7;
    if (!boldHead && !paintedHead && !wordHead && !table.headAt) break;
    if (table.headAt && !boldHead && !paintedHead && !wordHead && row.every(cell => cell.box[1] >= table.headAt - 1)) break;
    heads += 1;
  }
  for (const row of rows.slice(0, heads)) for (const cell of row) cell.header = true;
  table.heads = heads;
}

function finish(table) {
  for (const row of table.rows) {
    for (const cell of row) {
      cell.lines = buildLines(cell.segments);
      for (const line of cell.lines) line.page = table.page;
      cell.header = false;
    }
  }
  markHeads(table);
  return table;
}

export function tableFromGrid({ grid, box }, size, page) {
  const { rows, columns, edges } = gridRows(grid, size);
  // One column is a box around text, not a table.
  if (columns < 2 || rows.filter(row => row.length).length < 1) return null;
  const open = splitOpenCells(rows, columns, edges, size);
  return finish({ type: "table", page, box, ...(open || { rows, columns, edges }) });
}

// Some grids paint only the frame and a few lines, and leave the columns inside to the eye.
function splitOpenCells(rows, columns, edges, size) {
  const big = rows.flat().filter(cell => rowsOf(cell.segments).filter(row => row.segments.length > 1 && gaps(row).some(gap => gap > size)).length >= 3);
  if (!big.length || rows.length > 3) return null;
  const segments = rows.flat().flatMap(cell => cell.segments);
  const separators = clusterValues(rows.flat().flatMap(cell => [cell.box[1], cell.box[3]]), 2);
  const table = tableFromRows(segments, { size, separators, walls: edges.slice(1, -1) });
  return table && table.columns > columns ? table : null;
}

const gaps = row => row.segments.slice(1).map((segment, index) => segment.box[0] - row.segments[index].box[2]);

// Finds the white strips that run through the rows. A few rows may cross them, such as a title line.
function whiteStrips(rows, size, walls = [], tight = false) {
  const boxes = rows.flatMap(row => row.segments.map(segment => segment.box));
  const region = unionAll(boxes);
  const allowed = Math.floor(rows.length * 0.15);
  const points = [...new Set(boxes.flatMap(box => [box[0], box[2]]))].sort((a, b) => a - b);
  const strips = [];
  for (let index = 1; index < points.length; index += 1) {
    const [from, to] = [points[index - 1], points[index]];
    if (to - from < 0.05) continue;
    const middle = (from + to) / 2;
    const crossed = boxes.filter(box => box[0] < middle && box[2] > middle).length;
    if (crossed > allowed) continue;
    const last = strips.at(-1);
    if (last && from - last.to < 0.06) last.to = to;
    else strips.push({ from, to });
  }
  return strips.filter(strip => strip.from > region[0] && strip.to < region[2] &&
    (strip.to - strip.from >= size * (tight ? 0.2 : 0.75) || walls.some(wall => wall > strip.from - 2 && wall < strip.to + 2)));
}

// The places of the words in a segment, as far as the places of its letters are known.
function wordBoxes(segment) {
  return segment.items.flatMap(item => {
    if (!item.chars) return [{ from: item.box[0], to: item.box[2] }];
    return [...item.text.matchAll(/\S+/g)].map(({ index, 0: word }) => ({ from: item.chars[index], to: item.chars[index + word.length] ?? item.box[2] }));
  }).sort((a, b) => a.from - b.from);
}

// In a tight table the columns are no wider apart than words. There the words of a column begin
// at one place in most rows, and no word runs over that place.
function tightEdges(rows, size) {
  if (rows.length < 4) return [];
  const words = rows.map(row => row.segments.flatMap(wordBoxes).sort((a, b) => a.from - b.from));
  const edges = clusterValues(words.flatMap(row => row.slice(1).map(word => word.from)), size * 0.06);
  return edges.filter(edge => {
    let starts = 0;
    let crossed = 0;
    for (const row of words) {
      const index = row.findIndex(word => Math.abs(word.from - edge) < size * 0.12);
      if (index > 0 && edge - row[index - 1].to > size * 0.2) starts += 1;
      else if (row.some(word => word.from < edge - size * 0.12 && word.to > edge - size * 0.1)) crossed += 1;
    }
    return starts >= Math.max(3, rows.length * 0.6) && crossed <= rows.length * 0.15;
  });
}

// Cuts a segment in front of the word that begins at x.
function cutSegment(segment, x, size) {
  const [before, after] = [[], []];
  for (const item of segment.items) {
    const at = item.chars?.findIndex((value, index) => index > 0 && Math.abs(value - x) < size * 0.12 && item.text[index].trim() && !item.text[index - 1].trim()) ?? -1;
    if (at > 0) {
      const end = item.text.slice(0, at).trimEnd().length;
      before.push({ ...item, text: item.text.slice(0, end), chars: item.chars.slice(0, end), box: [item.box[0], item.box[1], item.chars[end] ?? x, item.box[3]] });
      after.push({ ...item, text: item.text.slice(at), chars: item.chars.slice(at), box: [item.chars[at], item.box[1], item.box[2], item.box[3]] });
    } else (item.box[0] < x - size * 0.12 ? before : after).push(item);
  }
  if (!before.length || !after.length) return [segment];
  return [before, after].map(items => ({ ...segment, items, text: undefined, style: undefined, box: unionAll(items.map(item => item.box)) }));
}

// separators: heights of level lines. walls: positions of upright lines.
export function tableFromRows(segments, { size, separators = [], walls = [], tight = false }) {
  if (tight) for (const edge of tightEdges(rowsOf(segments), size)) segments = segments.flatMap(segment => cutSegment(segment, edge, size));
  const lines = rowsOf(segments);
  const strips = whiteStrips(lines, size, walls, tight);
  if (!strips.length) return null;
  const region = unionAll(segments.map(segment => segment.box));
  const edges = [region[0], ...strips.map(strip => (strip.from + strip.to) / 2), region[2]];
  const columns = edges.length - 1;
  const steps = lines.slice(1).map((line, index) => line.base - lines[index].base);
  const step = Math.min(...steps.filter(value => value > size * 0.8), Infinity);
  const rows = [];
  lines.forEach((line, index) => {
    const cells = new Map();
    for (const segment of line.segments) {
      const over = edges.slice(0, -1).map((_, column) => column).filter(column =>
        Math.min(edges[column + 1], segment.box[2]) - Math.max(edges[column], segment.box[0]) > Math.min(size * 0.6, width(segment.box) * 0.5));
      const column = over[0] ?? 0;
      const span = Math.max(1, over.length);
      const holder = cells.get(column);
      if (holder) {
        holder.segments.push(segment);
        holder.colSpan = Math.max(holder.colSpan, span);
      } else cells.set(column, { column, colSpan: span, rowSpan: 1, segments: [segment] });
    }
    const above = lines[index - 1];
    const last = rows.at(-1);
    const separated = above && separators.some(y => y > above.base - size * 0.2 && y < line.base - size * 0.3);
    const goesOn = last && !separated && !cells.has(0) && line.base - above.base < step * 1.3 &&
      [...cells.values()].every(cell => cell.colSpan === 1 && last.cells.has(cell.column) && !numeric(cell.segments.map(textOf).join(" ")));
    if (goesOn) for (const cell of cells.values()) last.cells.get(cell.column).segments.push(...cell.segments);
    else rows.push({ cells, top: line.box[1], bottom: line.box[3] });
  });
  const filled = rows.map(({ cells, top, bottom }) => {
    const row = [];
    for (let column = 0; column < columns;) {
      const cell = cells.get(column) || { column, colSpan: 1, rowSpan: 1, segments: [] };
      while (cell.colSpan > 1 && [...Array(cell.colSpan - 1)].some((_, step) => cells.has(column + step + 1))) cell.colSpan -= 1;
      cell.box = [edges[column], top, edges[column + cell.colSpan], bottom];
      row.push(cell);
      column += cell.colSpan;
    }
    return row;
  });
  // A title in the middle of the first row belongs to the whole table.
  const alone = filled[0].filter(cell => cell.segments.length);
  if (filled.length > 1 && alone.length === 1 && columns > 1) {
    const box = unionAll(alone[0].segments.map(segment => segment.box));
    if (Math.abs(box[0] + box[2] - region[0] - region[2]) < size * 6 && box[0] > region[0] + size * 2) filled[0] = [{ ...alone[0], column: 0, colSpan: columns, box: [region[0], alone[0].box[1], region[2], alone[0].box[3]] }];
  }
  return { rows: filled, columns, edges };
}

// A frame with a few lines in it and columns of text, but without upright lines between them.
export function tableFromFrame({ box, segments, items }, size, page) {
  const rows = rowsOf(segments);
  if (rows.length < 2 || segments.some(segment => describe(segment).mono > 0.8)) return null;
  const lines = items.map(readLines);
  const inner = (list, from, to) => clusterValues(list.map(line => line.at), 3).filter(at => at > from + 3 && at < to - 3);
  const separators = inner(lines.flatMap(line => line.level), box[1], box[3]);
  const walls = inner(lines.flatMap(line => line.upright).filter(line => line.to - line.from > size), box[0], box[2]);
  if (rows.length < 3 && !separators.length) return null;
  const table = tableFromRows(segments, { size, separators, walls, tight: separators.length > 0 });
  if (!looksLikeTable(table, rows)) return null;
  const cells = table.rows.flat().filter(cell => cell.segments.length);
  if (cells.some(cell => rowsOf(cell.segments).length > 8) || (table.columns < 3 && !separators.length && !walls.length)) return null;
  const headLine = separators[0] - box[1] < (box[3] - box[1]) * 0.5 ? separators[0] : null;
  return finish({ type: "table", page, box, ...table, headAt: headLine });
}

const looksLikeTable = (table, rows) => table && table.columns > 1 && table.rows.length > 1 &&
  rows.filter(row => row.segments.length > 1).length >= rows.length * 0.5;

// Tables with level lines only: above, below and under the head.
export function tablesFromRules(rules, segments, { size, page }) {
  const tables = [];
  const level = rules.filter(rule => rule.direction === "level" && width(rule.box) > size * 8).sort((a, b) => a.box[1] - b.box[1]);
  const used = new Set();
  for (let first = 0; first < level.length; first += 1) {
    if (used.has(level[first])) continue;
    const group = [level[first]];
    for (const rule of level.slice(first + 1)) {
      const frame = group[0].box;
      const alike = Math.abs(rule.box[0] - frame[0]) < size * 1.5 && Math.abs(rule.box[2] - frame[2]) < size * 1.5;
      const partial = rule.box[0] > frame[0] - size && rule.box[2] < frame[2] + size;
      if (alike || partial) group.push(rule);
    }
    while (group.length > 1 && Math.abs(width(group.at(-1).box) - width(group[0].box)) > size * 3) group.pop();
    // The longest stretch of lines with a table between them.
    for (let last = group.length - 1; last > 0; last -= 1) {
      const box = [Math.min(group[0].box[0], group[last].box[0]) - size * 0.5, group[0].box[1], Math.max(group[0].box[2], group[last].box[2]) + size * 0.5, group[last].box[3]];
      const words = segments.filter(segment => !segment.used && holds(box, segment.box, 0));
      const rows = rowsOf(words);
      if (rows.length < 2 || words.some(segment => leader.test(textOf(segment)))) continue;
      const separators = group.slice(0, last + 1).map(rule => centerY(rule.box));
      const table = tableFromRows(words, { size, separators, tight: true });
      if (!looksLikeTable(table, rows)) continue;
      const cells = table.rows.flat().filter(cell => cell.segments.length);
      const long = cells.filter(cell => rowsOf(cell.segments).length > 8).length;
      if (long || (last === 1 && table.columns < 3 && median(words.map(segment => width(segment.box))) > size * 16)) continue;
      words.forEach(segment => { segment.used = "table"; });
      group.slice(0, last + 1).forEach(rule => used.add(rule));
      const headLine = separators.length > 2 && separators[1] - separators[0] < (separators.at(-1) - separators[0]) * 0.5 ? separators[1] : null;
      tables.push(finish({ type: "table", page, box, ...table, headAt: headLine }));
      break;
    }
  }
  return { tables, used };
}

// In a spreadsheet the numbers stand at the right of their cells and the titles at the left, so
// that a title seems to stand over the column before. Titles then go to the columns in order.
function withShiftedHead(rows, size) {
  const [head, ...rest] = rows;
  if (rest.length < 2) return null;
  const body = tableFromRows(rest.flatMap(row => row.segments), { size });
  if (!body || body.columns !== head.segments.length || rest.some(row => row.segments.length !== body.columns)) return null;
  const whole = tableFromRows(rows.flatMap(row => row.segments), { size });
  if (whole?.columns === body.columns || head.segments.some(segment => numeric(textOf(segment)))) return null;
  body.rows.unshift(head.segments.map((segment, column) => ({ column, colSpan: 1, rowSpan: 1, segments: [segment], box: segment.box })));
  return body;
}

// Columns of short text without lines. Only a clear picture counts: at least three rows, and either
// three columns or a column of numbers.
export function tablesFromAlignment(segments, { size, page, bands = [] }) {
  const tables = [];
  const rows = rowsOf(segments.filter(segment => !segment.used));
  const open = row => row.segments.length > 1 && gaps(row).every(gap => gap > size * 0.9) &&
    !row.segments.some(segment => describe(segment).mono > 0.8 || leader.test(textOf(segment)) || captionStart.test(textOf(segment)));
  for (let start = 0; start < rows.length; start += 1) {
    if (!open(rows[start])) continue;
    let end = start;
    while (end + 1 < rows.length && rows[end + 1].base - rows[end].base < size * 2.6 && open(rows[end + 1]) && Math.abs(rows[end + 1].size - rows[start].size) < size * 0.25) end += 1;
    const group = rows.slice(start, end + 1);
    start = end;
    // Every other row on a coloured stripe is a clear sign as well.
    const striped = group.some(row => bands.some(box => row.segments.every(segment => holds(box, segment.box))));
    if (group.length < (striped ? 2 : 3)) continue;
    const words = group.flatMap(row => row.segments);
    const table = withShiftedHead(group, size) || tableFromRows(words, { size });
    if (!table || table.columns < 2 || table.rows.length < (striped ? 2 : 3)) continue;
    const cells = table.rows.flat();
    const texts = cells.filter(cell => cell.segments.length);
    if (texts.length < cells.length * 0.75) continue;
    if (table.rows.slice(1).flat().some(cell => cell.colSpan > 1)) continue;
    if (texts.some(cell => cell.segments.some(segment => width(segment.box) > size * 18))) continue;
    if (texts.filter(cell => endsSentence(cell.segments.map(textOf).join(" ")) && cell.segments.map(textOf).join(" ").length > 12).length > texts.length * 0.25) continue;
    const share = column => {
      const own = table.rows.slice(1).map(row => row.find(cell => cell.column === column)).filter(cell => cell?.segments.length);
      return own.length ? own.filter(cell => numeric(cell.segments.map(textOf).join(" "))).length / own.length : 0;
    };
    const numbers = Array.from({ length: table.columns }, (_, column) => share(column)).filter(value => value > 0.7).length;
    // Text in narrow columns fills them and goes on with small letters in every line.
    const filled = texts.filter(cell => unionAll(cell.segments.map(segment => segment.box))[2] > cell.box[2] - size * 2.5).length;
    if (!numbers && filled > texts.length * 0.6 && texts.filter(cell => startsLower(textOf(cell.segments[0]))).length > texts.length * 0.4) continue;
    if (!striped && !(numbers >= 1 && table.columns > numbers && !(table.columns === 2 && share(0) > 0.7)) && !(table.columns >= 3 && (numbers || table.rows.length >= 4))) continue;
    // Bullets and numbers in front of text are a list.
    if (table.columns === 2 && median(words.filter((_, index) => index % 2 === 0).map(segment => width(segment.box))) < size * 1.6) continue;
    // Signatures beside each other are blocks of text.
    const sides = Array.from({ length: table.columns }, (_, column) => texts.filter(cell => cell.column === column).flatMap(cell => cell.segments)
      .map(segment => ({ box: segment.box, base: segment.base, size: segment.size, text: textOf(segment) })));
    if (sides.slice(1).every((side, column) => standSideBySide(sides[column], side, size))) continue;
    words.forEach(segment => { segment.used = "table"; });
    tables.push(finish({ type: "table", page, box: unionAll(words.map(segment => segment.box)), ...table, unruled: true }));
  }
  return tables;
}

// Whether rows of short pieces in columns are left that became no table: at least two rows with
// three columns, and more rows with two or three close to them.
export function hasLooseTable(segments, size) {
  let run = { three: 0, two: 0, last: -Infinity };
  for (const row of rowsOf(segments.filter(segment => !segment.used))) {
    const columns = row.segments.filter((segment, index) => index && segment.box[0] - row.segments[index - 1].box[2] > size * 1.1).length + 1;
    const small = median(row.segments.map(segment => width(segment.box))) < size * 13;
    // Columns of a newspaper go on in the middle of a sentence.
    const flowing = row.segments.filter(segment => startsLower(textOf(segment))).length > row.segments.length * 0.6;
    if (columns < 2 || !small || flowing) continue;
    if (row.base - run.last > size * 6) run = { three: 0, two: 0 };
    run[columns > 2 ? "three" : "two"] += 1;
    run.last = row.base;
    if (run.three > 1 && run.three + run.two > 2) return true;
  }
  return false;
}

const cellText = cell => cell.lines.map(textOf).join(" ");
const rowText = row => row.map(cellText).join("|");

// A table that goes on over a page break becomes one table. Returns the texts of repeated heads.
export function joinTables(first, second, size) {
  if (first.columns !== second.columns) return null;
  const same = first.edges.every((edge, index) => Math.abs((edge - first.edges[0]) - (second.edges[index] - second.edges[0])) < size * (first.unruled || second.unruled ? 2.5 : 1));
  if (!same) return null;
  const repeated = [];
  let skip = 0;
  while (skip < second.rows.length - 1 && skip < Math.max(first.heads || 0, 2) && first.rows[skip] && rowText(first.rows[skip]) === rowText(second.rows[skip]) && rowText(second.rows[skip]).length > 1) {
    repeated.push(...second.rows[skip].map(cellText).filter(Boolean));
    skip += 1;
  }
  if (skip) {
    for (const row of first.rows.slice(0, skip)) for (const cell of row) cell.header = true;
    first.heads = Math.max(first.heads || 0, skip);
  }
  const rows = second.rows.slice(skip);
  const [last, next] = [first.rows.at(-1), rows[0]];
  // A row that was cut by the page break: its first cells are empty and the text goes on.
  const cut = skip > 0 || first.heads ? next && next.length === last.length && next.some(cell => !cell.lines.length) && next.some(cell => cell.lines.length) &&
    !next[0].lines.length && next.every((cell, index) => cell.colSpan === last[index].colSpan && (!cell.lines.length || last[index].lines.length)) : false;
  if (cut) {
    rows.shift();
    next.forEach((cell, index) => last[index].lines.push(...cell.lines));
  }
  for (const cell of rows.flat()) cell.header = false;
  first.rows.push(...rows);
  first.lastBox = second.box;
  first.lastPage = second.page;
  return repeated;
}
