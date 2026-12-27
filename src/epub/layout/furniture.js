// Finds running heads, feet and page numbers. They repeat over the pages at one height, or
// count along with the pages. What stands there only once is content and stays.
import { textOf } from "./segments.js";
import { endsSentence, romanValue } from "./text.js";
import { height, unionAll, width } from "./util.js";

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

const keyOf = text => text.toLowerCase().replace(/\d+/g, "#").replace(/(^|[\s\-–—|])[ivxlc]+(?=$|[\s\-–—|])/g, "$1#").replace(/[^\p{L}#]+/gu, " ").trim();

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
    const slack = row.scanned ? row.size : Math.max(1.5, row.size * 0.25);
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
      row.numbered = !wordy && (!large || bare) && row.numbers.some(number => steady(counted.get(offsetOf(row, number))));
      row.repeated = /\p{L}{2}|\p{L}#|#\p{L}/u.test(row.key) && !wordy && steady(keys.get(row.key)) && (!large || keys.get(row.key).length >= total * 0.5);
      row.sure = row.numbered || row.repeated;
    }
    // Where most lines differ from page to page, the text begins.
    const share = slot.rows.filter(row => row.sure).length / slot.rows.length;
    if (share < 0.4) for (const row of slot.rows) row.sure = false;
  }
  const byPage = new Map();
  for (const row of rows) {
    const key = `${row.page}${row.edge}`;
    byPage.set(key, [...(byPage.get(key) || []), row]);
  }
  for (const list of byPage.values()) {
    list.sort((a, b) => a.depth - b.depth);
    let outer = true;
    for (const row of list) {
      const sure = row.slot.rows.filter(other => other.sure && other.page !== row.page);
      const alike = sure.filter(other => Math.abs(other.size - row.size) < row.size * 0.06);
      // A head that changes with every chapter: this height is known to hold heads of this size.
      const changing = outer && !row.sure && alike.length >= 3 && alike.length >= row.slot.rows.length * 0.4 &&
        row.gap > row.size * 1.5 && row.text.length < 110 && !(endsSentence(row.text) && row.text.length > 40);
      const loneNumber = outer && !row.sure && /^\W*(\d{1,4}|[ivxlc]+)\W*$/i.test(row.text) && sure.filter(other => other.numbered).length >= 3;
      if (!row.sure && !changing && !loneNumber) {
        outer = false;
        continue;
      }
      const onlyNumber = /^[^\p{L}]*$/u.test(row.text) || /^\W*[ivxlc]+\W*$/i.test(row.text);
      removed.push({ page: row.page, text: row.text, key: row.key, number: onlyNumber, box: row.box, edge: row.edge });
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

export function summarizeRemoved(removed) {
  const heads = new Map();
  let pageNumbers = 0;
  for (const { page, text, key, number } of removed) {
    if (number) {
      pageNumbers += 1;
      continue;
    }
    if (/#/.test(key)) pageNumbers += 1;
    if (!heads.has(key)) heads.set(key, { text: text.replace(/^\d{1,4}\s+|\s+\d{1,4}$/g, ""), pages: [] });
    heads.get(key).pages.push(page);
  }
  return { heads: [...heads.values()], pageNumbers, items: removed.map(({ page, text }) => ({ page, text })) };
}
