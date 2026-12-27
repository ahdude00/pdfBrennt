// What a Kindle book needs beside flow.js. Amazon's Kindle Publishing Guidelines list the tags,
// attributes and styles its converter knows; the Kindle variant uses only those. It has no SVG
// (letters in one are not supported), no child or neighbour selectors, no min() and no media queries.
import { unzlibSync, zlibSync } from "fflate";

// The body text names no size, line height, font or colour: the reader's settings must win.
export const kindleCss = `p{margin-top:0;margin-bottom:0;text-indent:1.3em}
p.first,p.center,p.right,p.caption,p.note,p.code,p.record{text-indent:0}
p.center{margin-top:.4em;margin-bottom:.4em;text-align:center}
p.right{margin-top:.4em;margin-bottom:.4em;text-align:right}
h1,h2,h3,h4,h5,h6{margin-top:1.4em;margin-bottom:.6em;font-weight:bold;text-align:left;text-indent:0}
h1{font-size:1.6em}
h2{font-size:1.35em}
h3{font-size:1.15em}
h4,h5,h6{font-size:1em}
ul,ol{margin-top:.6em;margin-bottom:.6em}
ol.lower-alpha{list-style-type:lower-alpha}
ol.upper-alpha{list-style-type:upper-alpha}
ol.lower-roman{list-style-type:lower-roman}
ol.upper-roman{list-style-type:upper-roman}
hr{margin-top:1.5em;margin-bottom:1.5em;margin-left:35%;margin-right:35%}
code{font-family:monospace}
div.code{margin-top:1em;margin-bottom:1em}
p.code{font-family:monospace;font-size:.85em;text-align:left}
figure{margin-top:1.2em;margin-bottom:1.2em;margin-left:0;margin-right:0;text-align:center}
figcaption,p.caption{margin-top:.5em;margin-bottom:.5em;font-size:.85em;text-align:center}
table{margin-top:1em;margin-bottom:1em;border-collapse:collapse;font-size:.85em}
th,td{padding:.3em;border-style:solid;border-width:1px;text-align:left;vertical-align:top}
div.record{margin-top:.8em;border-top-style:solid;border-top-width:1px}
p.record{text-align:left}
p.note{margin-top:.4em;margin-bottom:.4em;font-size:.85em}
div.notes{margin-top:2em;border-top-style:solid;border-top-width:1px}
span.underline{text-decoration:underline}
h1.rtl,h2.rtl,h3.rtl,h4.rtl,h5.rtl,h6.rtl,p.rtl,li.rtl,th.rtl,td.rtl{text-align:right}
`;

// Amazon advises tables below 100 rows and 11 columns.
const mostRows = 99;
export const mostColumns = 10;

const span = value => Math.min(1000, Math.max(1, Math.trunc(value) || 1));

// Every cell with its place. Columns in which no cell begins belong to a span only and go.
export function placeCells(rows) {
  const busy = [];
  const cells = [];
  rows.forEach((row, index) => {
    let column = 0;
    for (const cell of row) {
      if (!cell) continue;
      while (busy[index]?.[column]) column += 1;
      const width = span(cell.colSpan);
      const height = Math.min(span(cell.rowSpan), rows.length - index);
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) (busy[index + y] ??= [])[column + x] = true;
      cells.push({ cell, row: index, column, width, height });
      column += width;
    }
  });
  const starts = [...new Set(cells.map(({ column }) => column))].sort((a, b) => a - b);
  for (const place of cells) {
    const end = place.column + place.width;
    place.column = starts.indexOf(place.column);
    place.width = starts.filter((start, index) => index >= place.column && start < end).length;
  }
  return { cells, columns: starts.length };
}

// A long table → several, each with the head. A cell that reaches over a cut stands on both sides.
export function splitTable(block, head) {
  const { cells, columns } = placeCells(block.rows);
  const repeated = head < mostRows / 2 ? head : 0;
  const starting = block.rows.map(() => []);
  for (const place of cells) starting[place.row].push(place);
  const slice = (from, to) => Array.from({ length: to - from }, (_, offset) =>
    (offset ? starting[from + offset] : cells.filter(({ row, height }) => row <= from && row + height > from))
    .sort((a, b) => a.column - b.column)
    .map(({ cell, row, width, height }) => ({ ...cell, colSpan: width, rowSpan: Math.min(to, row + height) - from - offset })));
  if (block.rows.length <= mostRows) return [{ ...block, rows: slice(0, block.rows.length), head, columns }];
  const pieces = [];
  const step = mostRows - repeated;
  for (let start = repeated; start < block.rows.length; start += step) {
    const { caption, ...rest } = block;
    const rows = [...slice(0, repeated), ...slice(start, Math.min(block.rows.length, start + step))];
    pieces.push({ ...rest, ...(pieces.length || !caption ? {} : { caption }), rows, head: repeated, columns });
  }
  return pieces;
}

// Several spaces in a row and those at the start of a line, kept without white-space: pre-wrap.
export const codeLine = line => line.replace(/\n/gu, " ").replace(/\t/gu, "    ")
  .replace(/^ +| {2,}/gu, (spaces, start) => start ? `${"\u00a0".repeat(spaces.length - 1)} ` : "\u00a0".repeat(spaces.length)) || "\u00a0";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function writePng(chunks) {
  const bytes = new Uint8Array(8 + chunks.reduce((sum, { data }) => sum + data.length + 12, 0));
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  let offset = 8;
  for (const { name, data } of chunks) {
    view.setUint32(offset, data.length);
    for (let index = 0; index < 4; index += 1) bytes[offset + 4 + index] = name.charCodeAt(index);
    bytes.set(data, offset + 8);
    let crc = 0xffffffff;
    for (let index = offset + 4; index < offset + 8 + data.length; index += 1) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    view.setUint32(offset + 8 + data.length, ~crc >>> 0);
    offset += data.length + 12;
  }
  return bytes;
}

// Kindle does not support transparency, so a PNG from png.js gets white paper behind it.
export function opaquePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const chunks = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    chunks.push({ name: String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += length + 12;
  }
  const find = name => chunks.find(chunk => chunk.name === name)?.data;
  const header = find("IHDR");
  if (!header) return bytes;
  const onWhite = (value, alpha) => Math.round((value * alpha + 255 * (255 - alpha)) / 255);
  const alphas = find("tRNS");
  if (header[9] === 3 && alphas) {
    const palette = find("PLTE").map((value, index) => onWhite(value, alphas[Math.floor(index / 3)] ?? 255));
    return writePng(chunks.filter(({ name }) => name !== "tRNS").map(chunk => chunk.name === "PLTE" ? { name: "PLTE", data: palette } : chunk));
  }
  if (header[8] !== 8 || header[12] || ![4, 6].includes(header[9])) return bytes;

  const size = new DataView(header.buffer, header.byteOffset);
  const [width, height] = [size.getUint32(0), size.getUint32(4)];
  const step = header[9] === 6 ? 4 : 2;
  const packed = new Uint8Array(chunks.reduce((sum, { name, data }) => sum + (name === "IDAT" ? data.length : 0), 0));
  let filled = 0;
  for (const { name, data } of chunks) if (name === "IDAT") {
    packed.set(data, filled);
    filled += data.length;
  }
  const line = width * step;
  const source = unzlibSync(packed, { out: new Uint8Array((line + 1) * height) });
  const kept = step - 1;
  const output = new Uint8Array((width * kept + 1) * height);
  let above = new Uint8Array(line);
  for (let y = 0; y < height; y += 1) {
    const start = y * (line + 1);
    const type = source[start];
    const row = source.subarray(start + 1, start + 1 + line);
    for (let index = 0; index < line; index += 1) {
      const left = index >= step ? row[index - step] : 0;
      const up = above[index];
      const corner = index >= step ? above[index - step] : 0;
      let guess = 0;
      if (type === 1) guess = left;
      else if (type === 2) guess = up;
      else if (type === 3) guess = (left + up) >> 1;
      else if (type === 4) {
        const sum = left + up - corner;
        const [a, b, c] = [Math.abs(sum - left), Math.abs(sum - up), Math.abs(sum - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      row[index] += guess;
    }
    above = row;
    const target = y * (width * kept + 1);
    output[target] = 1;
    // Each sample as the difference to its left neighbour, which packs well enough.
    const last = [0, 0, 0];
    for (let x = 0; x < width; x += 1) for (let part = 0; part < kept; part += 1) {
      const value = onWhite(row[x * step + part], row[x * step + kept]);
      output[target + 1 + x * kept + part] = value - last[part];
      last[part] = value;
    }
  }
  const plain = header.slice();
  plain[9] = kept === 3 ? 2 : 0;
  return writePng([{ name: "IHDR", data: plain }, { name: "IDAT", data: zlibSync(output, { level: 6 }) }, { name: "IEND", data: new Uint8Array(0) }]);
}
