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

// The texts of the book. Whatever was found once is taken out, so a word that stands there
// twice has to be found twice.
class Shelf {
  constructor() {
    this.texts = [];
    this.words = new Map();
    this.pieces = null;
  }

  add(page, text) {
    const words = text.split(/\s+/).map(plain).filter(Boolean);
    if (!words.length) return;
    const entry = { page, words, free: words.map(() => true) };
    this.texts.push(entry);
    words.forEach((word, index) => {
      if (!this.words.has(word)) this.words.set(word, []);
      this.words.get(word).push({ entry, index });
    });
  }

  // A text that runs over several pages belongs to the page it starts on.
  takeWord(page, word) {
    const places = this.words.get(word);
    let best = -1;
    let nearest = Infinity;
    places?.forEach(({ entry }, index) => {
      const far = entry.page <= page ? page - entry.page : entry.page === page + 1 ? 1.5 : Infinity;
      if (far < nearest) [best, nearest] = [index, far];
    });
    if (best < 0) return false;
    const [{ entry, index }] = places.splice(best, 1);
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
    const found = this.pieces.findLast(piece => piece.page <= page + 1 && piece.text.includes(part));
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
  for (const item of texts) {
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
  for (const page of model.pages) {
    const { words: list, ocr } = pageWords(page);
    if (ocr) for (const item of page.items) if (item.type === "image") omittedPhotos.add(item.name);
    words.source += list.length;
    for (const text of list) {
      const word = plain(text);
      if (shelf.takeWord(page.number, word)) words.placed += 1;
      else open.push({ page: page.number, text, word });
    }
  }
  // From long to short, so that a short part does not break up a long one.
  for (const { page, text, word } of open.sort((a, b) => b.word.length - a.word.length)) {
    const parts = text.split(/[^\p{L}\p{N}]+/u).map(plain).filter(Boolean);
    if (shelf.takePart(page, word) || (parts.length > 1 && parts.every(part => shelf.takeWord(page, part) || shelf.takePart(page, part)))) words.placed += 1;
    else if (taken.takeWord(page, word) || taken.takePart(page, word)) words.removed += 1;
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
      if (item.type !== "image") continue;
      names.add(item.name);
      if (!firstPage.has(item.name)) firstPage.set(item.name, page.number);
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
