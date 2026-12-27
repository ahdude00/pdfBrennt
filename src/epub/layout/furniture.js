// Finds running heads, feet and page numbers. They repeat over the pages at one height, or
// count along with the pages. What stands there only once is content and stays.
import { textOf } from "./segments.js";
import { endsSentence, romanValue } from "./text.js";
import { height, median, unionAll, width } from "./util.js";

const zone = 0.17;
const deepest = 4;

// The numbers of a row that could be the page number: at its ends, or alone between other parts.
function pageNumbers(row) {
  const found = [];
  const add = (text, roman) => {
    const value = roman ? romanValue(text) : Number(text);
    if (value) found.push({ value, roman });
  };
  const texts = [...row.segments.map(textOf), row.text];
  for (const text of new Set(texts)) {
    const bare = text.replace(/^[\s\-–—|•·[\](]+|[\s\-–—|•·[\](]+$/gu, "");
    const total = /(?:^|\s)(\d{1,4})\s*(?:\/|of|von|de|sur|-)\s*\d{1,4}$/i.exec(bare);
    if (total) add(total[1], false);
    const last = /(?:^|[^\d.,])(\d{1,4})$/.exec(bare);
    if (last) add(last[1], false);
    const first = /^(\d{1,4})(?=$|[^\d.,])/.exec(bare);
    if (first) add(first[1], false);
    for (const match of [/(?:^|\s)([ivxlc]+)$/i.exec(bare), /^([ivxlc]+)(?=$|\s)/i.exec(bare)]) if (match) add(match[1], true);
  }
  return found;
}

const keyOf = text => text.toLowerCase().replace(/\d+/g, "#").replace(/(^|[\s\-–—|])[ivxlc]+(?=$|[\s\-–—|])/g, "$1#").replace(/[^\p{L}#]+/gu, "");

function edgeRows(page, segments) {
  const rows = [];
  for (const segment of [...segments].sort((a, b) => a.base - b.base)) {
    const row = rows.at(-1);
    if (row && Math.abs(row.base - segment.base) < Math.max(row.size, segment.size) * 0.35) row.segments.push(segment);
    else rows.push({ segments: [segment], base: segment.base, size: segment.size });
  }
  for (const row of rows) {
    row.segments.sort((a, b) => a.box[0] - b.box[0]);
    row.text = row.segments.map(textOf).join(" ");
    row.box = unionAll(row.segments.map(segment => segment.box));
    row.page = page.number;
  }
  const pick = (list, edge, limit, distance) => list.filter(limit).slice(0, deepest).map((row, depth) => {
    const next = list[depth + 1];
    return { ...row, edge, depth, at: distance(row), gap: next ? Math.abs(next.base - row.base) : Infinity };
  });
  return [
    ...pick(rows, "top", row => row.base < page.height * zone, row => row.base),
    ...pick([...rows].reverse(), "bottom", row => row.base > page.height * (1 - zone), row => page.height - row.base),
  ];
}

// Small capitals mix two sizes in one line, so any size in common counts.
const sharesType = (a, b) => Math.abs(a.size - b.size) < b.size * 0.06 || a.segments.some(one => one.items.some(item => b.segments.some(two => two.items.some(other =>
  other.font === item.font && Math.abs(other.size - item.size) < item.size * 0.03))));

// sheets: [{ page, segments, scanned }]. Marks segments as used and returns what was taken out.
export function removeFurniture(sheets, bodySize) {
  const total = sheets.length;
  const removed = [];
  if (total < 2) return removed;
  const rows = sheets.flatMap(({ page, segments, scanned }) =>
    edgeRows(page, segments.filter(segment => !segment.used)).map(row => ({ ...row, scanned, key: keyOf(row.text), numbers: pageNumbers(row) })));
  const enough = Math.min(3, Math.max(2, Math.ceil(total * 0.4)));

  // Rows of all pages at one height.
  const slots = [];
  for (const row of [...rows].sort((a, b) => a.edge.localeCompare(b.edge) || a.at - b.at)) {
    const slot = slots.at(-1);
    const slack = row.scanned ? Math.min(row.size, bodySize) * 0.6 : Math.max(1.5, Math.min(row.size, bodySize * 1.5) * 0.25);
    if (slot && slot.edge === row.edge && row.at - slot.last <= slack && row.at - slot.first <= slack * 3) {
      slot.rows.push(row);
      slot.last = row.at;
    } else slots.push({ edge: row.edge, first: row.at, last: row.at, rows: [row] });
  }

  // Signs count only when they come back page after page: a word such as "Example" that happens
  // to stand at one height on many pages, or a number that fits once, is content.
  const steady = pages => {
    const list = [...new Set(pages)].sort((a, b) => a - b);
    return list.length >= enough && list.length >= (list.at(-1) - list[0] + 1) * 0.4;
  };
  for (const slot of slots) {
    const keys = new Map();
    const counted = new Map();
    const note = (map, key, page) => map.set(key, [...(map.get(key) || []), page]);
    // The title of a book often is its running head as well. It is larger, or stands apart.
    const usual = new Map();
    for (const row of slot.rows) usual.set(row.key, [...(usual.get(row.key) || []), row]);
    const fitsHead = row => {
      const alike = usual.get(row.key);
      const [size, at] = [median(alike.map(other => other.size)), median(alike.map(other => other.at))];
      return row.size < size * 1.25 && Math.abs(row.at - at) < Math.max(3, size * 1.2);
    };
    const offsetOf = (row, { value, roman }) => `${roman}${value - row.page}`;
    for (const row of slot.rows) {
      row.slot = slot;
      note(keys, row.key, row.page);
      for (const offset of new Set(row.numbers.map(number => offsetOf(row, number)))) note(counted, offset, row.page);
    }
    for (const row of slot.rows) {
      const large = row.size > bodySize * 1.25;
      const wordy = row.text.length > 110;
      const bare = /^\W*([ivxlc]+|\d+)\W*$/i.test(row.text);
      row.bare = bare;
      row.numbered = !wordy && (!large || bare) && row.numbers.some(number => steady(counted.get(offsetOf(row, number))));
      row.repeated = /\p{L}{2}|\p{L}#|#\p{L}/u.test(row.key) && !wordy && steady(keys.get(row.key)) && fitsHead(row) && (!large || keys.get(row.key).length >= Math.max(3, total * 0.5));
      row.often = keys.get(row.key).length >= 5;
      row.sure = row.numbered || row.repeated;
    }
    // Where most lines differ from page to page, the text begins.
    const share = slot.rows.filter(row => row.sure).length / slot.rows.length;
    if (share < 0.4) for (const row of slot.rows) row.sure = false;
  }
  // Many books print the number at the foot only where a chapter opens and else in the head. The
  // distance between printed and counted number is known from there, or from other such feet.
  const offsets = new Map();
  for (const row of rows) for (const { value, roman } of row.numbers) {
    const offset = `${roman}${value - row.page}`;
    if (!offsets.has(offset)) offsets.set(offset, { sure: 0, bare: new Set() });
    if (row.numbered && row.sure) offsets.get(offset).sure += 1;
    if (row.bare) offsets.get(offset).bare.add(row.page);
  }
  for (const row of rows) {
    if (row.sure || !row.bare || row.depth > 0) continue;
    row.numbered = row.sure = row.numbers.some(({ value, roman }) => {
      const { sure, bare } = offsets.get(`${roman}${value - row.page}`);
      return sure >= enough || (bare.size >= 3 && row.slot.rows.filter(other => other.bare).length >= row.slot.rows.length * 0.6);
    });
  }
  const byPage = new Map();
  for (const row of rows) {
    const key = `${row.page}${row.edge}`;
    byPage.set(key, [...(byPage.get(key) || []), row]);
  }
  for (const list of byPage.values()) {
    list.sort((a, b) => a.depth - b.depth);
    // Heads stand apart from the text. Forms repeat whole lines at one height, and those stay.
    let head = 0;
    list.forEach((row, index) => {
      if (row.gap > row.size * 1.75 && list.slice(0, index + 1).every(other => other.sure)) head = index + 1;
    });
    list.forEach((row, index) => {
      if (row.sure && !row.numbered && index >= head && !(index === 0 && row.often)) row.sure = false;
    });
    let outer = true;
    for (const row of list) {
      const sure = row.slot.rows.filter(other => other.sure && other.page !== row.page);
      const alike = sure.filter(other => sharesType(other, row));
      // A head that changes with every chapter: this height is known to hold heads of this size.
      const changing = outer && !row.sure && alike.length >= 3 && alike.length >= row.slot.rows.length * 0.4 &&
        row.gap > row.size * 1.5 && row.text.length < 110 && !(endsSentence(row.text) && row.text.length > 40);
      const loneNumber = outer && !row.sure && /^\W*(\d{1,4}|[ivxlc]+)\W*$/i.test(row.text) && sure.filter(other => other.numbered).length >= 3;
      if (!row.sure && !changing && !loneNumber) {
        outer = false;
        continue;
      }
      const onlyNumber = /^[^\p{L}]*$/u.test(row.text) || /^\W*[ivxlc]+\W*$/i.test(row.text);
      removed.push({ page: row.page, text: row.text, key: row.key, number: onlyNumber, numbered: row.numbered || onlyNumber, box: row.box, edge: row.edge });
      for (const segment of row.segments) segment.used = "furniture";
    }
  }
  return removed;
}

// Logos and ornaments that stand at one place on many pages. The first one stays if it is a picture.
export function removeRepeatedFigures(sheets) {
  const seen = new Map();
  for (const sheet of sheets) {
    for (const figure of sheet.figures) {
      const { box, items } = figure;
      const atEdge = box[3] < sheet.page.height * 0.2 || box[1] > sheet.page.height * 0.82 || box[2] < sheet.page.width * 0.12 || box[0] > sheet.page.width * 0.88 ||
        width(box) * height(box) > sheet.page.width * sheet.page.height * 0.5;
      if (!atEdge) continue;
      const names = items.filter(item => item.type === "image").map(item => item.name).join();
      const key = [...box.map(value => Math.round(value / 3)), names || items.length, (figure.segments || []).map(textOf).join(" ")].join("|");
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push({ sheet, figure });
    }
  }
  const enough = Math.min(3, Math.max(2, Math.ceil(sheets.length * 0.4)));
  for (const list of seen.values()) {
    if (list.length < enough) continue;
    const keep = list[0].figure.items.some(item => item.type === "image") ? 1 : 0;
    for (const { sheet, figure } of list.slice(keep)) {
      sheet.figures.splice(sheet.figures.indexOf(figure), 1);
      sheet.repeated = [...(sheet.repeated || []), figure];
    }
  }
}

// heads: the texts, once each. pageNumbers: on how many pages a page number was taken out.
export function summarizeRemoved(removed) {
  const heads = new Map();
  const numbered = new Set();
  for (const { page, text, key, number, numbered: counts, contents } of removed) {
    if (counts) numbered.add(page);
    if (number || contents) continue;
    if (!heads.has(key)) heads.set(key, { text: text.replace(/^\d{1,4}\s+|\s+\d{1,4}$/g, ""), pages: [] });
    heads.get(key).pages.push(page);
  }
  return { heads: [...heads.values()], pageNumbers: numbered.size, items: removed.map(({ page, text }) => ({ page, text })) };
}
