// Rebuilds a table from its painted lines and coloured cells.
import { clusterValues, height, overlapX, overlapY, width } from "./util.js";

const tolerance = 3.2;

// Joins line pieces that lie on each other or continue each other.
function joinLines(lines) {
  const joined = [];
  for (const line of [...lines].sort((a, b) => a.at - b.at || a.from - b.from)) {
    const other = joined.findLast(item => Math.abs(item.at - line.at) < 0.8 && line.from <= item.to + 1.5 && line.to >= item.from - 1.5);
    if (other) {
      other.to = Math.max(other.to, line.to);
      other.from = Math.min(other.from, line.from);
      other.painted ||= line.painted;
    } else joined.push({ ...line });
  }
  return joined;
}

const nearest = (values, value) => values.reduce((best, item, index) => Math.abs(item - value) < Math.abs(values[best] - value) ? index : best, 0);

// How much of the stretch from..to is covered by lines at one position.
function covered(lines, at, from, to) {
  const parts = lines.filter(line => Math.abs(line.at - at) < tolerance && line.to > from && line.from < to)
    .map(line => [Math.max(from, line.from), Math.min(to, line.to)]).sort((a, b) => a[0] - b[0]);
  let sum = 0;
  let end = from;
  for (const [start, stop] of parts) {
    if (stop <= end) continue;
    sum += stop - Math.max(start, end);
    end = stop;
  }
  return sum / Math.max(0.1, to - from);
}

// lines: { level, upright, rectangles, other }. segments: the text inside the area.
// Returns { xs, ys, cells: [{ row, column, rowSpan, colSpan, box, fill, segments }] } or null.
export function findGrids(lines, segments, size) {
  const cut = seamBetween(lines, size);
  if (cut === null) {
    const grid = findGrid(lines, segments, size);
    return grid ? [grid] : null;
  }
  const part = (from, to) => ({
    level: lines.level.filter(line => line.at > from - 1 && line.at < to + 1),
    upright: lines.upright.map(line => ({ ...line, from: Math.max(line.from, from), to: Math.min(line.to, to) })).filter(line => line.to - line.from > 0.5),
    rectangles: lines.rectangles.filter(({ box }) => (box[1] + box[3]) / 2 > from && (box[1] + box[3]) / 2 < to),
    other: lines.other,
  });
  const middle = segment => (segment.box[1] + segment.box[3]) / 2;
  const upper = findGrids(part(-Infinity, cut), segments.filter(segment => middle(segment) < cut), size);
  const lower = findGrids(part(cut, Infinity), segments.filter(segment => middle(segment) >= cut), size);
  return upper && lower ? [...upper, ...lower] : null;
}

// Two tables can touch. Then the upright lines inside the first all end where others begin.
function seamBetween(lines, size) {
  const upright = joinLines(lines.upright).filter(line => line.to - line.from > size * 0.7);
  if (upright.length < 4) return null;
  const [left, right] = [Math.min(...upright.map(line => line.at)), Math.max(...upright.map(line => line.at))];
  const inner = upright.filter(line => line.at > left + size && line.at < right - size);
  const wide = joinLines(lines.level).filter(line => line.to - line.from > (right - left) * 0.95).map(line => line.at).sort((a, b) => a - b);
  for (const at of wide.slice(1, -1)) {
    const above = inner.filter(line => line.to < at + 2);
    const below = inner.filter(line => line.from > at - 2);
    if (above.length < 2 || !below.length || above.length + below.length < inner.length) continue;
    const places = clusterValues(above.map(line => line.at), tolerance);
    // The lines right above count: a head row with merged cells still shares its lines with the rows below.
    const shared = clusterValues(below.map(line => line.at), tolerance).filter(value => places.some(other => Math.abs(other - value) < tolerance * 1.5));
    if (places.length >= 2 && !shared.length) return at;
  }
  return null;
}

function findGrid(lines, segments, size) {
  const level = joinLines(lines.level);
  const upright = joinLines(lines.upright);
  const minimum = size * 0.7;
  const xs = clusterValues(upright.filter(line => line.to - line.from > minimum).map(line => line.at), tolerance);
  const ys = clusterValues(level.filter(line => line.to - line.from > minimum).map(line => line.at), tolerance);
  // Many tables have no line at their left and right edge, or at the top and bottom.
  const extend = (places, lines) => {
    if (!lines.length || !places.length) return;
    const longest = Math.max(...lines.map(line => line.to - line.from));
    const long = lines.filter(line => line.painted && line.to - line.from > longest * 0.25);
    if (!long.length) return;
    const [from, to] = [Math.min(...long.map(line => line.from)), Math.max(...long.map(line => line.to))];
    if (places[0] - from > size) places.unshift(from);
    if (to - places.at(-1) > size) places.push(to);
  };
  extend(xs, level);
  extend(ys, upright);
  if (xs.length < 2 || ys.length < 2 || xs.length * ys.length < 6 || xs.length > 60 || ys.length > 400) return null;
  const columns = xs.length - 1;
  const rows = ys.length - 1;
  // Cells grow over borders that are not painted.
  const owner = Array.from({ length: rows * columns }, (_, index) => index);
  const find = index => {
    while (owner[index] !== index) index = owner[index];
    return index;
  };
  const unite = (a, b) => {
    const [first, second] = [find(a), find(b)].sort((x, y) => x - y);
    owner[second] = first;
  };
  let borders = 0;
  let missing = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      if (column) {
        if (covered(upright, xs[column], ys[row], ys[row + 1]) >= 0.6) borders += 1;
        else {
          missing += 1;
          unite(index, index - 1);
        }
      }
      if (row) {
        if (covered(level, ys[row], xs[column], xs[column + 1]) >= 0.6) borders += 1;
        else {
          missing += 1;
          unite(index, index - columns);
        }
      }
    }
  }
  if (!borders || missing > borders * 1.2) return null;
  const groups = new Map();
  owner.forEach((_, index) => {
    const root = find(index);
    const [row, column] = [Math.floor(index / columns), index % columns];
    const group = groups.get(root);
    if (!group) groups.set(root, { row, column, lastRow: row, lastColumn: column, count: 1 });
    else {
      group.lastRow = Math.max(group.lastRow, row);
      group.column = Math.min(group.column, column);
      group.lastColumn = Math.max(group.lastColumn, column);
      group.count += 1;
    }
  });
  const cells = [];
  for (const group of groups.values()) {
    const rowSpan = group.lastRow - group.row + 1;
    const colSpan = group.lastColumn - group.column + 1;
    if (rowSpan * colSpan !== group.count) return null;
    cells.push({ row: group.row, column: group.column, rowSpan, colSpan, segments: [],
      box: [xs[group.column], ys[group.row], xs[group.lastColumn + 1], ys[group.lastRow + 1]] });
  }
  if (cells.length < 2) return null;
  // Every piece of text has to sit inside one cell.
  let crossing = 0;
  for (const segment of segments) {
    let best = null;
    let share = 0;
    for (const cell of cells) {
      const x = overlapX(cell.box, segment.box);
      const y = overlapY(cell.box, segment.box);
      if (x <= 0 || y <= 0) continue;
      const part = x * y / Math.max(0.01, width(segment.box) * height(segment.box));
      if (part > share) [best, share] = [cell, part];
    }
    if (!best || share < 0.55) crossing += 1;
    (best || cells[nearest(cells.map(cell => cell.box[1]), segment.box[1])]).segments.push(segment);
  }
  if (crossing > Math.max(1, segments.length * 0.06)) return null;
  for (const cell of cells) {
    const paint = lines.rectangles.filter(({ box, fill }) => fill && box[0] <= cell.box[0] + tolerance && box[2] >= cell.box[2] - tolerance &&
      box[1] <= cell.box[1] + tolerance && box[3] >= cell.box[3] - tolerance).at(-1);
    cell.fill = paint?.fill || null;
  }
  return { xs, ys, cells, columns, rows };
}

// Turns the cells into rows and drops rows and columns that hold nothing and only come from double lines.
export function gridRows(grid, size) {
  const { xs, ys } = grid;
  const thinRow = Array.from({ length: grid.rows }, (_, row) => ys[row + 1] - ys[row] < size * 0.6);
  const thinColumn = Array.from({ length: grid.columns }, (_, column) => xs[column + 1] - xs[column] < size * 0.35);
  const before = (flags, index) => index - flags.slice(0, index).filter(Boolean).length;
  const cells = [];
  for (const cell of grid.cells) {
    const row = before(thinRow, cell.row);
    const column = before(thinColumn, cell.column);
    const rowSpan = before(thinRow, cell.row + cell.rowSpan) - row;
    const colSpan = before(thinColumn, cell.column + cell.colSpan) - column;
    if ((!rowSpan || !colSpan) && !cell.segments.length) continue;
    cells.push({ ...cell, row, column, rowSpan: Math.max(1, rowSpan), colSpan: Math.max(1, colSpan) });
  }
  const count = before(thinRow, grid.rows);
  const rows = Array.from({ length: Math.max(1, count, ...cells.map(cell => cell.row + 1)) }, () => []);
  for (const cell of cells) rows[cell.row].push(cell);
  rows.forEach(row => row.sort((a, b) => a.column - b.column));
  return { rows, columns: before(thinColumn, grid.columns), edges: xs.filter((_, index) => !thinColumn[index]) };
}
