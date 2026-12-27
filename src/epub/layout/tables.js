// Builds tables: from painted grids, from tables with only a few lines, and from columns of
// short text without any lines when the signs are strong.
import { gridRows } from "./grid.js";
import { buildLines, describe, textOf } from "./segments.js";
import { captionStart, endsSentence, leader } from "./text.js";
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
function whiteStrips(rows, size, walls = []) {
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
    (strip.to - strip.from >= size * 0.75 || walls.some(wall => wall > strip.from - 2 && wall < strip.to + 2)));
}

// separators: heights of level lines. walls: positions of upright lines.
export function tableFromRows(segments, { size, separators = [], walls = [] }) {
  const lines = rowsOf(segments);
  const strips = whiteStrips(lines, size, walls);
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
  return { rows: filled, columns, edges };
}

const looksLikeTable = (table, rows) => table && table.columns > 1 && table.rows.length > 1 &&
  rows.filter(row => row.segments.length > 1).length >= rows.length * 0.5;

// Tables with level lines only: above, below and under the head.
export function tablesFromRules(rules, segments, { size, page, grown = [] }) {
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
      const table = tableFromRows(words, { size, separators });
      if (!looksLikeTable(table, rows)) continue;
      const cells = table.rows.flat().filter(cell => cell.segments.length);
      const long = cells.filter(cell => rowsOf(cell.segments).length > 8).length;
      if (long || (last === 1 && table.columns < 3 && median(words.map(segment => width(segment.box))) > size * 16)) continue;
      words.forEach(segment => { segment.used = "table"; });
      group.slice(0, last + 1).forEach(rule => used.add(rule));
      const headLine = separators.length > 2 && separators[1] - separators[0] < (separators.at(-1) - separators[0]) * 0.5 ? separators[1] : null;
      tables.push(finish({ type: "table", page, box: unionAll([box, ...grown]), ...table, headAt: headLine }));
      break;
    }
  }
  return { tables, used };
}

// Columns of short text without lines. Only a clear picture counts: at least three rows, and either
// three columns or a column of numbers.
export function tablesFromAlignment(segments, { size, page }) {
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
    if (group.length < 3) continue;
    const words = group.flatMap(row => row.segments);
    const table = tableFromRows(words, { size });
    if (!table || table.columns < 2 || table.rows.length < 3) continue;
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
    if (!(numbers >= 1 && table.columns > numbers && !(table.columns === 2 && share(0) > 0.7)) && !(table.columns >= 3 && (numbers || table.rows.length >= 4))) continue;
    // Bullets and numbers in front of text are a list.
    if (table.columns === 2 && median(words.filter((_, index) => index % 2 === 0).map(segment => width(segment.box))) < size * 1.6) continue;
    words.forEach(segment => { segment.used = "table"; });
    tables.push(finish({ type: "table", page, box: unionAll(words.map(segment => segment.box)), ...table, unruled: true }));
  }
  return tables;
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
