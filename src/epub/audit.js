// Checks the finished book against the PDF: is every word and every picture still there?
// It knows nothing about how the layout works and only compares what goes in with what comes out.

// Letters and digits in one form, so that hyphens, spaces and typographic variants do not count.
const plain = text => text.normalize("NFKC").toLowerCase().replace(/[İı]|i\u0307/g, "i").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = text => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, number, name) =>
  hex || number ? String.fromCodePoint(parseInt(hex || number, hex ? 16 : 10)) : entities[name] ?? all);

const runText = runs => (runs || []).map(run => run.text).join("");

function marker(value, numbering = "1") {
  if (/a/i.test(numbering)) return String.fromCodePoint(96 + value);
  if (!/i/i.test(numbering)) return String(value);
  let text = "";
  for (const [number, letters] of [[100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]) {
    while (value >= number) {
      text += letters;
      value -= number;
    }
  }
  return text;
}

function* blockTexts(block) {
  if (block.caption) yield runText(block.caption);
  if (block.type === "list" || block.items) {
    for (const [index, item] of block.items.entries()) {
      // The reader paints the number of an item, so it is not in its text.
      if (block.ordered) yield marker((block.start || 1) + index, block.numbering);
      yield runText(item.runs);
      if (item.children) yield* blockTexts(item.children);
    }
  } else if (block.type === "code") yield block.lines.join("\n");
  else if (block.type === "table") for (const cell of block.rows.flat()) yield runText(cell.runs);
  else if (block.type === "drawing") {
    // Every text element on its own: drawings have no reading order to rely on.
    for (const fragment of block.svg) for (const [, inner] of fragment.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) yield decode(inner.replace(/<[^>]*>/g, ""));
  } else if (block.type === "break") yield block.text || "";
  else if (block.runs) yield (block.type === "note" ? block.marker || "" : "") + runText(block.runs);
}

const most = 4e8; // letters looked through for parts of words, about a second

// The texts of the book. Whatever was found once is taken out, so a word that stands there
// twice has to be found twice.
class Shelf {
  constructor() {
    this.texts = [];
    this.words = new Map();
    this.pieces = null;
    this.effort = 0;
  }

  add(page, text) {
    const words = text.split(/\s+/).map(plain).filter(Boolean);
    if (!words.length) return;
    const entry = { page, words, free: words.map(() => true) };
    this.texts.push(entry);
    words.forEach((word, index) => {
      if (!this.words.has(word)) this.words.set(word, { pages: new Map(), order: null });
      const { pages } = this.words.get(word);
      if (!pages.has(page)) pages.set(page, []);
      pages.get(page).push({ entry, index });
    });
  }

  // A text that runs over several pages belongs to the page it starts on.
  takeWord(page, word) {
    const places = this.words.get(word);
    if (!places) return false;
    // The nearest page first: this one, the one before, the next one, then further back.
    let list = [page, page - 1, page + 1].map(number => places.pages.get(number)).find(found => found?.length);
    if (!list) {
      places.order ??= [...places.pages.keys()].sort((a, b) => a - b);
      while (places.order.length && !places.pages.get(places.order.at(-1)).length) places.order.pop();
      const before = places.order.findLast(number => number < page && places.pages.get(number).length);
      list = places.pages.get(before);
    }
    if (!list?.length) return false;
    const { entry, index } = list.pop();
    entry.free[index] = false;
    return true;
  }

  // Parts of words: what a line end or a change of type has cut looks different in the book.
  takePart(page, part) {
    if (!this.pieces) {
      this.pieces = [];
      for (const { page: start, words, free } of this.texts) {
        let piece = "";
        words.forEach((word, index) => {
          if (free[index]) piece += word;
          if (piece && (!free[index] || index === words.length - 1)) {
            this.pieces.push({ page: start, text: piece });
            piece = "";
          }
        });
      }
    }
    // Few words need this. When thousands do, the book is broken anyway, and the search stops
    // before it takes minutes.
    const found = this.effort < most ? this.pieces.findLast(piece => {
      if (piece.page > page + 1) return false;
      this.effort += piece.text.length + 20;
      return piece.text.includes(part);
    }) : null;
    if (!found) return false;
    const at = found.text.indexOf(part);
    const rest = found.text.slice(at + part.length);
    found.text = found.text.slice(0, at);
    if (rest) this.pieces.splice(this.pieces.indexOf(found) + 1, 0, { page: found.page, text: rest });
    return true;
  }
}

// Words of the PDF page. Letters painted one by one are put together where they touch.
function pageWords(page) {
  const texts = page.items.filter(item => item.type === "text" && item.text.trim());
  const invisible = texts.filter(item => item.invisible);
  const area = page.width * page.height;
  const photo = page.items.filter(item => item.type === "image").reduce((sum, { box }) => sum + (box[2] - box[0]) * (box[3] - box[1]), 0) > area * 0.45;
  const count = list => list.reduce((sum, item) => sum + item.text.length, 0);
  const ocr = photo && count(invisible) > count(texts) * 0.8;
  const words = [];
  const seen = new Set();
  let previous = null;
  const rings = texts.filter(item => /^[©®℗]$/.test(item.text.trim()));
  for (const item of texts) {
    // The letter inside a ring that means © on its own.
    if (rings.length && /^[crp]$/i.test(item.text.trim()) && rings.some(ring => overlap(ring.box, item.box) > 0.9)) continue;
    if (item.invisible && !ocr && texts.some(other => !other.invisible && overlap(other.box, item.box) > 0.3)) continue;
    // The same word painted twice at one place is a shadow or imitated bold type.
    const key = `${item.text.trim()}|${Math.round(item.size)}`;
    const place = `${key}|${Math.round(item.box[0] / item.size * 3)}|${Math.round(item.base / item.size * 3)}`;
    const near = [-1, 0, 1].some(x => [-1, 0, 1].some(y => seen.has(`${key}|${Math.round(item.box[0] / item.size * 3) + x}|${Math.round(item.base / item.size * 3) + y}`)));
    seen.add(place);
    if (near && item.text.trim().length > 1) continue;
    const parts = item.text.split(/\s+/);
    const touches = previous && !/\s$/.test(previous.text) && !/^\s/.test(item.text) && Math.abs(previous.base - item.base) < item.size * 0.1 &&
      Math.abs(item.box[0] - previous.box[2]) < item.size * 0.12 && Math.abs(previous.size - item.size) < item.size * 0.05;
    parts.forEach((part, index) => {
      if (!part) return;
      if (index === 0 && touches && words.length) words[words.length - 1] += part;
      else words.push(part);
    });
    previous = item;
  }
  return { words: words.filter(word => plain(word)), ocr };
}

function overlap(a, b) {
  const x = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const y = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return x > 0 && y > 0 ? x * y / Math.max(0.01, (b[2] - b[0]) * (b[3] - b[1])) : 0;
}

/**
 * Returns { words: { source, placed, removed, missing: [{ page, text }] }, images: { source, placed, omitted, missing } }.
 * `removed` counts words the layout took out on purpose and listed in report.removed.
 */
export function auditBook(model, book) {
  const shelf = new Shelf();
  for (const block of book.blocks) for (const text of blockTexts(block)) shelf.add(block.page, text);
  const taken = new Shelf();
  for (const { page, text } of book.report?.removed?.items || []) taken.add(page, text);

  const words = { source: 0, placed: 0, removed: 0, missing: [] };
  const omittedPhotos = new Set();
  const open = [];
  let cut = null; // the first half of a word at the end of the page before
  for (const page of model.pages) {
    const { words: list, ocr } = pageWords(page);
    if (ocr) for (const item of page.items) if (item.type === "image") omittedPhotos.add(item.name);
    words.source += list.length;
    const halves = new Set();
    // Both halves of a word that is cut at a line end count when the whole word is in the book.
    const joined = (first, second) => /\p{L}[-\u2010\u00ad]$/u.test(first) && /^\p{Ll}/u.test(second) && shelf.takeWord(page.number, plain(first + second));
    if (cut) {
      const at = list.slice(0, 14).findIndex(text => joined(cut.text, text));
      if (at >= 0) {
        halves.add(at);
        words.placed += 1;
      } else open.push(cut);
      cut = null;
    }
    list.forEach((text, index) => {
      if (halves.has(index)) {
        words.placed += 1;
        return;
      }
      if (index < list.length - 1 && !halves.has(index + 1) && joined(text, list[index + 1])) {
        halves.add(index + 1);
        words.placed += 1;
        return;
      }
      const word = plain(text);
      if (shelf.takeWord(page.number, word)) words.placed += 1;
      else open.push({ page: page.number, text, word });
    });
    const last = open.findLast(entry => /\p{L}[-\u2010\u00ad]$/u.test(entry.text));
    if (last?.page === page.number && page !== model.pages.at(-1) && list.lastIndexOf(last.text) > list.length * 0.8) {
      open.splice(open.lastIndexOf(last), 1);
      cut = last;
    }
  }
  // From long to short, so that a short part does not break up a long one. A word cut by a page
  // break can have lost its place to the same word on another page, so the last look is wider.
  const left = open.sort((a, b) => b.word.length - a.word.length).filter(({ page, word }) => {
    if (shelf.takePart(page, word) || (word.length > 2 && shelf.takePart(Infinity, word))) words.placed += 1;
    else if (taken.takeWord(page, word) || taken.takePart(page, word)) words.removed += 1;
    else return true;
    return false;
  });
  for (const { page, text } of left) {
    // Punctuation ties words together that stand apart in the book, as in "Method......4".
    const parts = text.split(/[^\p{L}\p{N}]+/u).map(plain).filter(Boolean);
    if (parts.length > 1 && parts.every(part => [shelf, taken].some(place => place.takeWord(page, part) || place.takePart(page, part)))) words.placed += 1;
    else words.missing.push({ page, text });
  }
  words.missing.sort((a, b) => a.page - b.page);

  const used = new Set();
  for (const block of book.blocks) {
    if (block.type === "image") used.add(block.name);
    if (block.type === "drawing") for (const name of block.images) used.add(name);
  }
  const names = new Set();
  const firstPage = new Map();
  for (const page of model.pages) {
    for (const item of page.items) {
      if (item.type === "text") continue;
      // Patterns and masks hold pictures as well.
      const inside = [...[...(item.svg || "").matchAll(/href="images\/([^"#?]+)"/g)].map(([, name]) => name), ...(item.images ?? [])];
      for (const name of item.type === "image" ? [item.name, ...inside] : inside) {
        names.add(name);
        if (!firstPage.has(name)) firstPage.set(name, page.number);
      }
    }
  }
  const images = { source: names.size, placed: 0, omitted: 0, missing: [] };
  for (const name of names) {
    if (used.has(name)) images.placed += 1;
    else if (omittedPhotos.has(name)) images.omitted += 1;
    else images.missing.push({ page: firstPage.get(name), name });
  }
  return { words, images };
}
