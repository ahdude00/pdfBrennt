// Book (see layout/index.js) → flowing EPUB 3. The reader keeps control of font, size, margins
// and night mode; the styles below only say what the parts of the text are.
import { codeLine, kindleCss, mostColumns, opaquePng, placeCells, splitTable } from "./kindle.js";
import { isLanguage, packageEpub, wordsFor } from "./package.js";
import { cleanDrawing, cleanText, dataUrl, escapeXml, safeUrl } from "./xml.js";

// Weak e-readers fail on very long documents. Sizes are in characters of markup, estimated.
const softSize = 100_000; // from here on, the next heading starts a new document
const hardSize = 180_000; // from here on, the next block does
const shortChapter = 1500; // characters of text, less than a page

const words = {
  tr: { notes: "Notlar", back: "Metne dön", image: "Resim", drawing: "Çizim", page: number => ` (sayfa ${number})`, missing: "Bu resim eklenemedi",
    summary: "Bu kitap bir PDF dosyasından otomatik olarak dönüştürüldü. Başlıklar, listeler, tablolar ve notlar işaretlidir." },
  en: { notes: "Notes", back: "Back to the text", image: "Image", drawing: "Drawing", page: number => ` (page ${number})`, missing: "This image could not be added",
    summary: "This book was converted from a PDF file automatically. Headings, lists, tables and notes are marked up." },
};

// Every letter of a drawing has its own place.
const drawingCss = "text{white-space:pre;font-kerning:none;font-variant-ligatures:none;letter-spacing:0;word-spacing:0}";

const css = `body{overflow-wrap:break-word;word-wrap:break-word}
p{margin:0;text-indent:1.3em;widows:2;orphans:2;-webkit-hyphens:auto;hyphens:auto}
h1+p,h2+p,h3+p,h4+p,h5+p,h6+p,hr+p,figure+p,table+p,pre+p,ul+p,ol+p,p.center,p.right{text-indent:0}
p.center{text-align:center}
p.right{text-align:right}
p.center,p.right{-webkit-hyphens:none;hyphens:none;margin:.4em 0}
h1,h2,h3,h4,h5,h6{margin:1.4em 0 .6em;line-height:1.25;font-weight:bold;text-align:left;text-indent:0;-webkit-hyphens:none;hyphens:none;page-break-after:avoid;break-after:avoid;page-break-inside:avoid;break-inside:avoid}
[dir=rtl]{text-align:right}
h1{font-size:1.6em}
h2{font-size:1.35em}
h3{font-size:1.15em}
h4,h5,h6{font-size:1em}
sup,sub{font-size:.75em;line-height:0}
ul,ol{margin:.6em 0;padding:0 0 0 1.6em}
[dir=rtl]>li{text-align:right}
ul[dir=rtl],ol[dir=rtl]{padding:0 1.6em 0 0}
li{margin:.2em 0}
li>ul,li>ol{margin:.2em 0}
hr{width:30%;margin:1.5em auto;border:0;border-top:1px solid}
code,pre{font-family:monospace}
code{font-size:.88em;-webkit-hyphens:none;hyphens:none}
pre code{font-size:1em}
pre{margin:1em 0;font-size:.8em;line-height:1.4;text-align:left;text-indent:0;white-space:pre-wrap;-webkit-hyphens:none;hyphens:none}
pre span{display:block;padding-left:2em;text-indent:-2em}
figure{margin:1.2em 0;text-align:center;page-break-inside:avoid;break-inside:avoid}
figure img,figure svg{height:auto;vertical-align:middle}
figure img{background-color:#fff}
figcaption,caption{margin:.5em 0;font-size:.85em;text-align:center;text-indent:0}
svg ${drawingCss}
table{margin:1em auto;border-collapse:collapse;font-size:.85em;line-height:1.35}
th,td{padding:.3em .5em;border:1px solid;text-align:left;vertical-align:top;text-indent:0}
tr{page-break-inside:avoid;break-inside:avoid}
table.dense{font-size:.7em}
table.dense th,table.dense td{padding:.2em .25em;overflow-wrap:anywhere}
aside,p.note{font-size:.85em}
aside p,p.note{margin:.4em 0;text-indent:0}
section.notes{margin-top:2em;border-top:1px solid}
@media (max-width:36em){
table.wide{font-size:.75em}
table.wide th,table.wide td{padding:.2em .25em}
table.tight th,table.tight td{overflow-wrap:anywhere}
table.cards{font-size:.85em}
table.cards,table.cards caption,table.cards tbody,table.cards tr,table.cards th,table.cards td{display:block}
table.cards thead{display:none}
table.cards tr{margin:0 0 .8em;border-top:2px solid}
table.cards th,table.cards td{border:0;border-bottom:1px solid;padding:.3em .5em;overflow-wrap:break-word}
table.cards td:empty{display:none}
table.cards [data-label]::before{content:attr(data-label) ": ";font-weight:bold}
}
`;

const lengthOf = runs => (runs ?? []).reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
const plain = runs => (runs ?? []).map(({ text }) => text).join("");
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const number = value => String(Number(value.toFixed(2)));

// Every list of runs in a block, in reading order.
export function* runLists(block) {
  if (block.runs) yield block.runs;
  if (block.type === "list") {
    for (const { runs, children } of block.items) {
      yield runs ?? [];
      if (children) yield* runLists({ ...children, type: "list" });
    }
  }
  if (block.type === "table") for (const row of block.rows) for (const cell of row) if (cell) yield cell.runs ?? [];
  if (block.caption) yield block.caption;
}

const textLength = block => [...runLists(block)].reduce((sum, runs) => sum + lengthOf(runs), 0)
  + (block.type === "code" ? block.lines.reduce((sum, line) => sum + line.length, 0) : 0);

function sizeOf(block) {
  let size = 20;
  for (const runs of runLists(block)) size += 20 + lengthOf(runs) + 12 * runs.length;
  if (block.type === "code") for (const line of block.lines) size += line.length + 14;
  if (block.type === "drawing") for (const fragment of block.svg) size += fragment.length;
  return size;
}

// Turkish or English from common short words; null when the text is neither or too short.
export function guessLanguage(text) {
  const counts = { tr: 0, en: 0 };
  let total = 0;
  for (const [word] of cleanText(text).slice(0, 40_000).toLocaleLowerCase("tr").matchAll(/[\p{L}\p{M}]+/gu)) {
    total += 1;
    if (/^(ve|bir|bu|için|ile|olarak|daha|gibi|olan|çok|değil|kadar|sonra|göre|veya|ancak|ise|her|şu|mi|mı|ki|hem)$/u.test(word)) counts.tr += 1;
    // Lower case the Turkish way: "It" and "Is" begin with an ı.
    else if (/^(the|of|and|to|[iı]n|[iı]s|that|for|[iı]t|with|as|are|th[iı]s|be|on|not|by|from|was|you)$/u.test(word)) counts.en += 1;
  }
  if (total < 8) return /[ğışİ]/u.test(text) ? "tr" : null;
  // Such words are about a tenth of a Turkish text and a third of an English one.
  const turkish = counts.tr / total / 0.1;
  const english = counts.en / total / 0.3;
  if (Math.max(turkish, english) < 0.35) return /[ğış]/u.test(text) ? "tr" : null;
  return turkish >= english ? "tr" : "en";
}

function bookLanguage(model, book) {
  for (const language of [book.language, model.language]) if (isLanguage(language)) return language;
  let text = "";
  for (const block of book.blocks) {
    if (text.length > 40_000) break;
    if (block.type !== "code") for (const runs of runLists(block)) text += `${plain(runs)} `;
  }
  return guessLanguage(text) ?? "und";
}

// Cuts one very long table, list or listing into several, so that no document gets too long.
function* pieces(block) {
  const size = sizeOf(block);
  const parts = size > hardSize ? Math.ceil(size / softSize) : 1;
  const key = { code: "lines", list: "items", table: "rows" }[block.type];
  if (parts === 1 || !key) return yield block;
  const all = block[key];
  const head = block.type === "table" ? headRows(all) : 0;
  const length = Math.ceil(all.length / parts);
  for (let start = 0; start < all.length;) {
    let end = Math.min(all.length, start + length);
    // A cell that spans rows stays in one piece.
    if (block.type === "table") {
      for (let row = start; row < Math.min(end, all.length); row += 1) for (const cell of all[row]) end = Math.max(end, row + (cell?.rowSpan ?? 1));
    }
    const piece = { ...block, [key]: all.slice(start, end) };
    if (start > 0) {
      delete piece.caption;
      if (block.type === "list" && block.ordered) piece.start = (block.start ?? 1) + start;
      if (head) piece.rows = [...all.slice(0, head), ...piece.rows];
    }
    yield piece;
    start = end;
  }
}

// The heading level that starts a new document, or 0 when the sections are so short that a
// new page for each would only get in the way.
function chapterLevel(blocks) {
  for (let level = 1; level <= 6; level += 1) {
    const chapters = [];
    for (const block of blocks) {
      if (block.type === "heading" && block.level <= level) chapters.push(0);
      else if (chapters.length) chapters[chapters.length - 1] += textLength(block);
    }
    if (chapters.length < 2) continue;
    chapters.sort((a, b) => a - b);
    return chapters[chapters.length >> 1] >= shortChapter ? level : 0;
  }
  return 0;
}

// Blocks → lists of blocks, one for each document.
function divide(blocks, noteSize) {
  const level = chapterLevel(blocks);
  const documents = [];
  let current = [];
  let size = 0;
  const close = next => {
    documents.push(current);
    current = next;
    size = next.reduce((sum, block) => sum + sizeOf(block), 0);
  };
  for (const block of blocks) {
    const heading = block.type === "heading";
    let weight = sizeOf(block);
    for (const runs of runLists(block)) for (const { note } of runs) if (note) weight += noteSize(note);
    const onlyHeadings = current.every(({ type }) => type === "heading");
    if (!onlyHeadings) {
      if (heading && (block.level <= level || size > softSize)) close([]);
      else if (size + weight > hardSize && size > hardSize / 10) {
        // Headings move along with the text they belong to.
        let last = current.length;
        while (current[last - 1].type === "heading") last -= 1;
        close(current.splice(last));
      }
    }
    current.push(block);
    size += weight;
  }
  if (current.length) documents.push(current);
  return documents;
}

function luminance(color) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(color ?? "");
  if (!match) return null;
  const channels = match.slice(1).map(value => {
    const share = parseInt(value, 16) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return { channels, value: 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2] };
}

// A coloured word keeps its hue, but gets a brightness that reads well on white and on black
// (contrast 4.5 on both), so it survives night mode. Black, white and grey follow the reader.
export function readableColor(color) {
  const light = luminance(color);
  if (!light) return null;
  const { channels, value } = light;
  const parts = color.match(/[\da-f]{2}/giu).map(part => parseInt(part, 16));
  if (Math.max(...parts) - Math.min(...parts) < 40) return null;
  const goal = 0.179;
  const mixed = value > goal ? channels.map(channel => channel * goal / value)
    : channels.map(channel => channel + (1 - channel) * (goal - value) / (1 - value));
  return `#${mixed.map(channel => Math.round(255 * (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055))
    .toString(16).padStart(2, "0")).join("")}`;
}

// The colour most of the text has is the body colour, whatever it is.
function bodyColor(blocks) {
  const counts = new Map();
  for (const block of blocks) if (block.type !== "heading") for (const runs of runLists(block)) {
    for (const { text, color } of runs) counts.set(color, (counts.get(color) ?? 0) + (text?.length ?? 0));
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

const rtlLetter = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]|\ud83a[\udc00-\udfff]/u;
function direction(text, language) {
  const letter = /\p{L}/u.exec(text)?.[0];
  const rtl = letter ? rtlLetter.test(letter) : null;
  const base = /^(ar|he|fa|ur)\b/iu.test(language);
  return rtl === null || rtl === base ? "" : ` dir="${rtl ? "rtl" : "ltr"}"`;
}

function columnsOf(rows) {
  // Which column each cell starts in, spans included, and the longest word of each column.
  const busy = [];
  const longest = [];
  let spans = false;
  rows.forEach((row, index) => {
    let column = 0;
    for (const cell of row) {
      if (!cell) continue;
      while (busy[index]?.[column]) column += 1;
      const width = clamp(Math.trunc(cell.colSpan) || 1, 1, 1000);
      const height = clamp(Math.trunc(cell.rowSpan) || 1, 1, rows.length - index);
      if (width > 1 || height > 1) spans = true;
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) (busy[index + y] ??= [])[column + x] = true;
      const word = Math.max(0, ...plain(cell.runs).split(/\s+/u).map(({ length }) => length));
      for (let x = 0; x < width; x += 1) longest[column + x] = Math.max(longest[column + x] ?? 0, word / width);
      column += width;
    }
  });
  return { longest: Array.from(longest, value => value ?? 0), spans };
}

// The rows at the top that hold only headers, unless a cell reaches from them into the body.
function headRows(rows) {
  let count = 0;
  while (count < rows.length && rows[count].length && rows[count].every(cell => !cell || cell.header)) count += 1;
  if (count === rows.length) return 0;
  return rows.slice(0, count).some((row, index) => row.some(cell => index + (cell?.rowSpan ?? 1) > count)) ? 0 : count;
}

// Looks up a clip, mask, gradient or pattern of any page. Their ids are unique in the book.
export function definitionFinder(model) {
  let all = null;
  return id => {
    all ??= new Map(model.pages.flatMap(({ defs }) => [...(defs ?? [])]));
    return all.get(id);
  };
}

// Names the fonts a drawing asks for, so that only these end up in the file.
export function collectFonts(fonts) {
  const classes = new Map();
  const files = new Map();
  const rules = [];
  return {
    files,
    css: () => rules.join(""),
    classOf(id) {
      if (classes.has(id)) return classes.get(id);
      const font = fonts.get(id);
      const name = `f${classes.size + 1}`;
      classes.set(id, name);
      const generic = font?.mono ? "monospace" : font?.serif === false ? "sans-serif" : "serif";
      if (font?.data?.length > 4) {
        const opentype = font.data[0] === 0x4f; // "OTTO"
        const path = `fonts/${name}.${opentype ? "otf" : "ttf"}`;
        files.set(path, { type: opentype ? "font/otf" : "font/ttf", bytes: font.data });
        rules.push(`@font-face{font-family:"${name}";src:url(${path})}\n.${name}{font-family:"${name}",${generic}}\n`);
      } else rules.push(`.${name}{font-family:${generic}${font?.bold ? ";font-weight:bold" : ""}${font?.italic ? ";font-style:italic" : ""}}\n`);
      return name;
    },
  };
}

function drawingParts(block, find, options) {
  const [x, y] = block.box.map(value => value - 1);
  const width = Math.max(1, block.box[2] - x + 1);
  const height = Math.max(1, block.box[3] - y + 1);
  const inner = cleanDrawing(block.svg, find, options);
  // Lines are drawn for white paper and must stay visible at night. A drawing that has only
  // light colours came from a dark page.
  const lights = [...inner.matchAll(/\s(?:fill|stroke)="(#[\da-f]{6})"/giu)].map(([, color]) => luminance(color).value);
  const paper = lights.length && lights.every(value => value > 0.6) ? "#333333" : "#ffffff";
  const letters = [...inner.matchAll(/>([^<]+)</gu)].map(([, value]) => value).join(" ")
    .replace(/&(amp|lt|gt|quot|apos);/gu, (match, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name]));
  const content = `<rect x="${number(x)}" y="${number(y)}" width="${number(width)}" height="${number(height)}" fill="${paper}"/>\n${inner}`;
  return { x, y, width, height, letters, content };
}

const openSvg = ({ x, y, width, height }, attributes) => '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
  + `viewBox="${[x, y, width, height].map(number).join(" ")}" ${attributes}>\n`;

// The drawings of a book by the name under which writeFlowEpub looks for their picture.
const namedDrawings = book => book.blocks.filter(({ type }) => type === "drawing").map((block, index) => [`drawing-${index + 1}`, block]);

/**
 * Every drawing as an SVG document that needs nothing else, for the page to paint. Width and
 * height are CSS pixels at the size in print. An `svg` is made when it is read, because each
 * holds its fonts and pictures.
 */
export function drawingsToPaint(model, book) {
  const find = definitionFinder(model);
  return namedDrawings(book).map(([key, block]) => {
    const [width, height] = [2, 3].map(side => Math.max(1, Math.round((block.box[side] - block.box[side - 2] + 2) * 4 / 3)));
    return {
      key, page: block.page, width, height,
      get svg() {
        let nextId = 0;
        const fonts = collectFonts(model.fonts);
        const image = name => model.images.has(name) ? dataUrl(model.images.get(name)) : null;
        const art = drawingParts(block, find, { newId: () => `s${nextId += 1}`, image, font: fonts.classOf });
        const css = fonts.css().replace(/url\((fonts\/[\w.-]+)\)/gu, (match, path) => `url(${dataUrl(fonts.files.get(path))})`);
        return `${openSvg(art, `width="${width}" height="${height}"`)}<style>${css}${drawingCss}</style>\n${art.content}\n</svg>`;
      },
    };
  });
}

/**
 * Writes the book as XHTML. `inert` leaves out every link address and `omit` holds blocks whose
 * picture is replaced by a sentence; both are for the preview. `kindle` keeps to what Amazon's
 * converter knows (see kindle.js); `painted` then holds the pictures of the drawings by key.
 * Returns what packageEpub needs.
 */
export function renderBook(model, book, { inert = false, omit = new Map(), kindle = false, painted = new Map() } = {}) {
  const language = bookLanguage(model, book);
  const text = wordsFor(language, words);
  const blocks = book.blocks.flatMap(block => [...pieces(block)])
    .flatMap(block => kindle && block.type === "table" ? splitTable(block, headRows(block.rows)) : [block]);

  const files = new Map();
  const imagePaths = new Map();
  const fonts = collectFonts(model.fonts);
  const findDefinition = definitionFinder(model);
  let nextId = 0;
  let missingAlt = false;
  let pictures = 0;
  let tables = 0;

  const notes = new Map();
  for (const block of blocks) if (block.type === "note" && !notes.has(block.id)) notes.set(block.id, { block, key: `note-${notes.size + 1}`, references: 0 });
  const mentioned = new Set();
  const mention = block => {
    for (const runs of runLists(block)) for (const { note } of runs) {
      if (!notes.has(note) || mentioned.has(note)) continue;
      mentioned.add(note);
      mention(notes.get(note).block);
    }
  };
  for (const block of blocks) if (block.type !== "note") mention(block);
  // A note nobody refers to stays where it was, as text: some reading systems hide notes.
  const inText = blocks.filter(block => block.type !== "note" || !mentioned.has(block.id) || notes.get(block.id).block !== block);
  const divided = divide(inText, id => notes.has(id) ? sizeOf(notes.get(id).block) : 0);

  // Where everything is has to be known before the first link is written.
  const targets = new Map();
  const headingKeys = new Map();
  const documents = divided.map((list, index) => {
    const document = { name: `part-${String(index + 1).padStart(3, "0")}.xhtml`, blocks: list, notes: [] };
    const collect = block => {
      if (block.type === "heading") {
        const key = `heading-${headingKeys.size + 1}`;
        headingKeys.set(block, key);
        if (block.id != null && !targets.has(block.id)) targets.set(block.id, { document, key });
      }
      for (const runs of runLists(block)) for (const { note: id } of runs) {
        const note = notes.get(id);
        if (!note || note.document) continue;
        note.document = document;
        document.notes.push(note);
        collect(note.block);
      }
    };
    list.forEach(collect);
    return document;
  });
  const commonColor = bodyColor(blocks);
  const drawingKeys = new Map(namedDrawings(book).map(([key, block]) => [block, key]));

  let current;
  const address = ({ document, key }) => document === current ? `#${key}` : `${document.name}#${key}`;

  function imagePath(name) {
    const image = model.images.get(name);
    if (!image) return null;
    if (!imagePaths.has(name)) {
      const path = `images/image-${imagePaths.size + 1}.${image.type === "image/jpeg" ? "jpg" : "png"}`;
      imagePaths.set(name, path);
      files.set(path, { type: image.type, bytes: kindle && image.type === "image/png" ? opaquePng(image.bytes) : image.bytes });
    }
    return imagePaths.get(name);
  }

  // Runs → pieces with one style each. Spaces are single, never at the ends, and a run that is
  // only a space takes the style before it, so equal runs around it join.
  function tidy(runs, heading) {
    const result = [];
    for (const run of runs ?? []) {
      const note = notes.has(run.note) ? run.note : null;
      // The second paragraph of a list item.
      if (run.text === "\n") {
        if (result.length && !result.at(-1).lineBreak) result.push({ text: "\n", lineBreak: true });
        continue;
      }
      // A row of dots leads the eye on paper; on a phone it only overflows.
      let value = cleanText(run.text).replace(/[ \t\n\f\u2028\u2029]+/gu, " ").replace(/([.·…])(?: ?\1){10,}/gu, match => match[0].repeat(10));
      const last = result.at(-1);
      if (value[0] === " " && (!last || /\s$/u.test(last.text))) value = value.slice(1);
      if (!value && note && last?.note !== note) value = cleanText(notes.get(note).block.marker) || "*";
      if (!value) continue;
      if (value === " ") {
        last.text += " ";
        continue;
      }
      const target = note ? null : targets.get(run.target);
      const href = note || target ? null : safeUrl(run.href);
      const linked = note || target || href;
      const style = {
        note, target, href, bold: !heading && Boolean(run.bold), italic: Boolean(run.italic), mono: Boolean(run.mono),
        sup: Boolean(run.sup), sub: Boolean(run.sub) && !run.sup,
        // Struck-out words are no longer valid, for example in a contract. The line must not get lost.
        strike: Boolean(run.strike), underline: Boolean(run.underline) && !heading && !linked,
        color: heading || linked || run.color === commonColor ? null : readableColor(run.color),
      };
      if (last && Object.keys(style).every(key => last[key] === style[key])) last.text += value;
      else result.push({ text: value, ...style });
    }
    if (result.length) result.at(-1).text = result.at(-1).text.trimEnd();
    return result.filter(({ text: value }) => value);
  }

  function refer(run) {
    const note = notes.get(run.note);
    note.references += 1;
    const id = `${note.key}-from${note.references > 1 ? `-${note.references}` : ""}`;
    note.from ??= { document: current, key: id };
    return { note, id };
  }

  // As in Amazon's example: the link stands inside the raised sign.
  function noteLink(run, html) {
    const { note, id } = refer(run);
    const link = `<a id="${id}" href="${address(note)}" epub:type="noteref">${html}</a>`;
    return run.sup ? `<sup>${link}</sup>` : run.sub ? `<sub>${link}</sub>` : link;
  }

  function inline(runs, { heading = false } = {}) {
    return tidy(runs, heading).map(run => {
      if (run.lineBreak) return "<br/>";
      const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(run.text);
      let html = escapeXml(middle);
      if (run.color) html = `<span style="color:${run.color}">${html}</span>`;
      if (run.mono) html = `<code>${html}</code>`;
      if (run.italic) html = `<i>${html}</i>`;
      if (run.bold) html = `<b>${html}</b>`;
      if (run.underline) html = kindle ? `<span class="underline">${html}</span>` : `<u>${html}</u>`;
      // Of the tags for struck-out text only <del> is in both lists of the guidelines; the style
      // line-through is in the list of what is not supported.
      if (run.strike) html = kindle ? `<del>${html}</del>` : `<s>${html}</s>`;
      if (run.note && kindle && !inert) return before + noteLink(run, html) + after;
      if (run.sup) html = `<sup>${html}</sup>`;
      if (run.sub) html = `<sub>${html}</sub>`;
      if (run.note) {
        const { note, id } = refer(run);
        html = inert ? `<a>${html}</a>` : `<a id="${id}" href="${address(note)}" epub:type="noteref" role="doc-noteref">${html}</a>`;
      } else if (run.target) html = inert ? `<a>${html}</a>` : `<a href="${address(run.target)}">${html}</a>`;
      else if (run.href) html = inert ? `<a>${html}</a>` : `<a href="${escapeXml(run.href)}">${html}</a>`;
      return before + html + after;
    }).join("");
  }

  function list(block) {
    const tag = block.ordered ? "ol" : "ul";
    const start = block.ordered && Number.isInteger(block.start) && block.start !== 1 ? ` start="${block.start}"` : "";
    // Text elsewhere may speak of "b)", so lettered lists keep their letters.
    const letters = block.ordered && /^[aAiI]$/u.test(block.numbering ?? "") ? ` type="${block.numbering}"` : "";
    const items = block.items.filter(item => item.children || plain(item.runs).trim());
    if (!items.length) return "";
    return `<${tag}${letters}${start}${direction(plain(items[0].runs), language)}>\n${items.map(({ runs, children }) =>
      `<li>${inline(runs)}${children ? list(children) : ""}</li>\n`).join("")}</${tag}>`;
  }

  function table({ rows, caption }) {
    const filled = rows.filter(row => row.length);
    if (!filled.length) return "";
    tables += 1;
    const head = headRows(rows);
    const { longest, spans } = columnsOf(rows);
    // The least width in em. A phone page holds about 21.
    const width = longest.reduce((sum, letters) => sum + Math.min(letters, 30) * 0.5 + 1, 0) * 0.85;
    const cards = width > 21 && head === 1 && !spans && longest.length > 2 && rows.every(row => row.every(Boolean) && row.length === rows[0].length);
    const labels = cards ? rows[0].map(({ runs }) => tidy(runs).map(run => run.text).join("")) : [];
    const cell = (value, column, row) => {
      if (!value) return "";
      const limit = row < head ? head : rows.length;
      const colSpan = clamp(Math.trunc(value.colSpan) || 1, 1, 1000);
      const rowSpan = clamp(Math.trunc(value.rowSpan) || 1, 1, limit - row);
      const attributes = `${colSpan > 1 ? ` colspan="${colSpan}"` : ""}${rowSpan > 1 ? ` rowspan="${rowSpan}"` : ""}${direction(plain(value.runs), language)}${
        row >= head && labels[column] ? ` data-label="${escapeXml(labels[column])}"` : ""}`;
      const scope = row < head ? (colSpan > 1 ? "colgroup" : "col") : (rowSpan > 1 ? "rowgroup" : "row");
      return value.header ? `<th scope="${scope}"${attributes}>${inline(value.runs)}</th>` : `<td${attributes}>${inline(value.runs)}</td>`;
    };
    const lines = (from, to) => rows.slice(from, to).map((row, index) => `<tr>${row.map((value, column) => cell(value, column, from + index)).join("")}</tr>\n`).join("");
    const title = inline(caption);
    // Words and numbers break only where even small type does not fit ("tight").
    // No scrolling box around it: a reading system that shows pages cannot break such a box.
    const names = [cards ? "cards" : width > 21 ? "wide" : "", !cards && width > 25 ? "tight" : "", width > 36 ? "dense" : ""].filter(Boolean).join(" ");
    return `<table${names ? ` class="${names}"` : ""}>\n${title ? `<caption>${title}</caption>\n` : ""}${
      head ? `<thead>\n${lines(0, head)}</thead>\n` : ""}<tbody>\n${lines(head, rows.length)}</tbody>\n</table>`;
  }

  // --- The Kindle variant of the blocks ---

  // Class and direction; without selectors for attributes the class says which side the text is on.
  function marks(name, value) {
    const side = direction(value, language);
    const names = [name, side.includes("rtl") ? "rtl" : ""].filter(Boolean).join(" ");
    return `${names ? ` class="${names}"` : ""}${side}`;
  }

  const kindleParagraph = (name, runs) => {
    const html = inline(runs);
    return html && `<p${marks(name, plain(runs))}>${html}</p>`;
  };

  function kindleTable({ rows, caption, head, columns }) {
    if (!rows.some(row => row.length)) return "";
    tables += 1;
    // Above the table: a caption inside it is one of the things that make a conversion fail.
    const title = kindleParagraph("caption", caption);
    const body = columns > mostColumns ? records(rows, head) : grid(rows, head);
    return [title, body].filter(Boolean).join("\n");
  }

  function grid(rows, head) {
    const cell = ({ runs, header, colSpan, rowSpan }) => {
      const tag = header ? "th" : "td";
      return `<${tag}${colSpan > 1 ? ` colspan="${colSpan}"` : ""}${rowSpan > 1 ? ` rowspan="${rowSpan}"` : ""}${marks("", plain(runs))}>${inline(runs)}</${tag}>`;
    };
    const lines = list => list.map(row => `<tr>${row.map(cell).join("")}</tr>\n`).join("");
    return `<table>\n${head ? `<thead>\n${lines(rows.slice(0, head))}</thead>\n` : ""}<tbody>\n${lines(rows.slice(head))}</tbody>\n</table>`;
  }

  // A table that is too wide for any Kindle: each row as a list of "column: value". The heads
  // come first once as they are, for links in them and for columns that hold nothing.
  function records(rows, head) {
    const { cells, columns } = placeCells(rows);
    const over = (place, column) => place.column <= column && place.column + place.width > column;
    const heads = cells.filter(({ row }) => row < head);
    const labels = Array.from({ length: columns }, (_, column) => heads.filter(place => over(place, column))
      .map(({ cell }) => tidy(cell.runs).map(run => run.text).join("").trim()).filter(Boolean).join(", "));
    const parts = heads.map(({ cell }) => inline(cell.runs)).filter(Boolean);
    const written = parts.length ? [`<div class="record">\n<p class="record">${parts.join(" · ")}</p>\n</div>`] : [];
    const byRow = rows.map(() => []);
    for (const place of cells) for (let row = Math.max(head, place.row); row < place.row + place.height; row += 1) byRow[row].push(place);
    for (const row of byRow.slice(head)) {
      const values = row.sort((a, b) => a.column - b.column).map(place => {
        const html = inline(place.cell.runs);
        if (!html) return "";
        const label = [...new Set(labels.slice(place.column, place.column + place.width))].filter(Boolean).join(" / ");
        return `<p${marks("record", label || plain(place.cell.runs))}>${label ? `<b>${escapeXml(label)}:</b> ` : ""}${html}</p>\n`;
      }).join("");
      if (values) written.push(`<div class="record">\n${values}</div>`);
    }
    return written.join("\n");
  }

  function kindleList(block) {
    const items = block.items.filter(item => item.children || plain(item.runs).trim());
    if (!items.length) return "";
    const tag = block.ordered ? "ol" : "ul";
    const numbering = block.ordered && { a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman" }[block.numbering];
    const start = block.ordered && Number.isInteger(block.start) && block.start !== 1 ? ` start="${block.start}"` : "";
    return `<${tag}${numbering ? ` class="${numbering}"` : ""}${start}${direction(plain(items[0].runs), language)}>\n${items.map(({ runs, children }) =>
      `<li${marks("", plain(runs))}>${inline(runs)}${children ? kindleList(children) : ""}</li>\n`).join("")}</${tag}>`;
  }

  // Only a share of the width, larger than on paper because the screen is narrower than a page,
  // and less for a tall picture. Kindle ignores or does not know the other limits.
  function kindlePicture(path, alt, share, width, height, caption) {
    const part = Math.min(100, clamp(Number(share) || 1, 0.02, 1) * 160, width / height * 140);
    return figure(`<img src="${path}" alt="${alt}" style="width:${Math.max(1, Math.round(part))}%"/>`, caption);
  }

  function kindleDrawing(block) {
    pictures += 1;
    const { letters, width, height } = drawingParts(block, findDefinition, { newId: () => "s", image: () => null, font: () => "" });
    if (omit.has(block)) return figure(`<p class="center">[${escapeXml(omit.get(block))}]</p>`, block.caption);
    const alt = alternative(block, "drawing", letters);
    const picture = painted.get(drawingKeys.get(block));
    // Without a picture at least all the words are there.
    if (!picture) return figure(`<p class="center">[${escapeXml(text.missing)}: ${escapeXml(letters.replace(/\s+/gu, " ").trim()) || alt}]</p>`, block.caption);
    const path = `images/${drawingKeys.get(block)}.${picture.type === "image/jpeg" ? "jpg" : "png"}`;
    files.set(path, { type: picture.type, bytes: picture.bytes });
    return kindlePicture(path, alt, block.share, width, height, block.caption);
  }

  // `before` is the block that stands above: a paragraph after another one is indented.
  function kindleWrite(block, before) {
    if (block.type === "heading") {
      const html = inline(block.runs, { heading: true });
      const level = clamp(Math.trunc(block.level) || 1, 1, 6);
      return html ? `<h${level} id="${headingKeys.get(block)}"${marks("", plain(block.runs))}>${html}</h${level}>` : `<div id="${headingKeys.get(block)}"></div>`;
    }
    if (block.type === "note") return kindleParagraph("note", block.marker ? [{ text: `${block.marker} ` }, ...block.runs] : block.runs);
    if (block.type === "paragraph") {
      return kindleParagraph(["center", "right"].includes(block.align) ? block.align : before?.type === "paragraph" ? "" : "first", block.runs);
    }
    if (block.type === "list") return kindleList(block);
    if (block.type === "code") return `<div class="code">\n${block.lines.map(line => `<p class="code">${escapeXml(codeLine(cleanText(line)))}</p>\n`).join("")}</div>`;
    if (block.type === "table") return kindleTable(block);
    if (block.type === "drawing") return kindleDrawing(block);
    return write(block);
  }

  // Amazon asks for links both ways and shows this form.
  function kindleNotes(list) {
    if (!list.length) return "";
    return `<div class="notes">\n${list.map(note => {
      const marker = escapeXml(cleanText(note.block.marker).trim() || "*");
      const link = inert || !note.from ? marker : `<a href="${address(note.from)}" epub:type="noteref">${marker}</a>`;
      return `<aside id="${note.key}" epub:type="footnote"><p${marks("note", plain(note.block.runs))}>${link} ${inline(note.block.runs)}</p></aside>`;
    }).join("\n")}\n</div>`;
  }

  // --- Both variants ---

  // Width as on paper, but on a phone not smaller than it was in print, and never higher than
  // the screen. Readers that do not know min() keep the plain share.
  function pictureSize(share, width, height) {
    const part = clamp(Number(share) || 1, 0.02, 1);
    const tall = `${number(width / height * 90)}vh`;
    return `width:${Math.round(part * 100)}%;max-width:${width / height > 2 ? "100%" : tall};min-width:min(100%,${number(part * 36)}em,${tall})`;
  }

  function figure(picture, caption) {
    const title = inline(caption);
    return `<figure>${picture}${title ? `\n<figcaption${direction(plain(caption), language)}>${title}</figcaption>` : ""}</figure>`;
  }

  function alternative(block, kind, inside = "") {
    const alt = cleanText(block.alt || inside).replace(/\s+/gu, " ").trim();
    if (!cleanText(block.alt).trim()) missingAlt = true;
    return escapeXml(alt.length > 500 ? `${alt.slice(0, 499)}…` : alt || `${text[kind]}${block.page ? text.page(block.page) : ""}`);
  }

  function image(block) {
    pictures += 1;
    const data = model.images.get(block.name);
    const alt = alternative(block, "image");
    if (omit.has(block) || !data) return figure(`<p class="center">[${escapeXml(omit.get(block) ?? text.missing)}: ${alt}]</p>`, block.caption);
    if (kindle) return kindlePicture(imagePath(block.name), alt, block.share, data.width, data.height, block.caption);
    return figure(`<img src="${imagePath(block.name)}" alt="${alt}" width="${data.width}" height="${data.height}" style="${pictureSize(block.share, data.width, data.height)}"/>`, block.caption);
  }

  function drawing(block) {
    pictures += 1;
    if (omit.has(block)) return figure(`<p class="center">[${escapeXml(omit.get(block))}]</p>`, block.caption);
    const art = drawingParts(block, findDefinition, { newId: () => `s${nextId += 1}`, image: imagePath, font: fonts.classOf });
    return figure(openSvg(art, `width="${Math.round(art.width)}" height="${Math.round(art.height)}" role="img" aria-label="${alternative(block, "drawing", art.letters)}" style="${pictureSize(block.share, art.width, art.height)}"`)
      + `${art.content}\n</svg>`, block.caption);
  }

  function write(block) {
    if (block.type === "heading") {
      const html = inline(block.runs, { heading: true });
      const level = clamp(Math.trunc(block.level) || 1, 1, 6);
      // Kept even without text: a link may point here.
      return html ? `<h${level} id="${headingKeys.get(block)}"${direction(plain(block.runs), language)}>${html}</h${level}>` : `<div id="${headingKeys.get(block)}"></div>`;
    }
    if (block.type === "paragraph" || block.type === "note") {
      const runs = block.type === "note" && block.marker ? [{ text: `${block.marker} ` }, ...block.runs] : block.runs;
      const html = inline(runs);
      const name = block.type === "note" ? "note" : ["center", "right"].includes(block.align) ? block.align : "";
      return html && `<p${name ? ` class="${name}"` : ""}${direction(plain(block.runs), language)}>${html}</p>`;
    }
    if (block.type === "list") return list(block);
    if (block.type === "code") {
      // Each line is a block of its own, so a line that wraps is indented and stays recognisable.
      return `<pre><code>${block.lines.map(line => `<span>${escapeXml(line).replace(/\n/gu, " ").replace(/\t/gu, "    ")}\n</span>`).join("")}</code></pre>`;
    }
    if (block.type === "table") return table(block);
    if (block.type === "image") return image(block);
    if (block.type === "drawing") return drawing(block);
    if (block.type === "break") return "<hr/>";
    throw new Error(`Unknown block: ${block.type}`);
  }

  // The notes stand at the end of the document that refers to them. There reading systems find
  // them for a pop-up, and without one the link leads to a readable list.
  function noteList(list) {
    if (!list.length) return "";
    return `<section class="notes" epub:type="footnotes" role="doc-endnotes" aria-label="${text.notes}">\n${list.map(note => {
      const marker = escapeXml(cleanText(note.block.marker).trim() || "*");
      const link = inert || !note.from ? marker : `<a href="${address(note.from)}" role="doc-backlink" title="${text.back}">${marker}</a>`;
      return `<aside id="${note.key}" epub:type="footnote" role="doc-footnote"><p${direction(plain(note.block.runs), language)}>${link} ${inline(note.block.runs)}</p></aside>`;
    }).join("\n")}\n</section>`;
  }

  const headingText = block => tidy(block.runs.filter(({ note }) => !notes.has(note)), true).map(run => run.text).join("").trim();
  const headings = blocks.filter(block => block.type === "heading" && headingText(block));
  const title = [book.title, model.title].map(value => cleanText(value).trim()).find(Boolean) || (headings[0] ? headingText(headings[0]) : "");
  const toc = [];
  let chapter = title;
  const written = documents.map(document => {
    current = document;
    const own = document.blocks.filter(block => headings.includes(block));
    const name = own[0] ? headingText(own[0]) : chapter;
    if (own.length) chapter = headingText(own.at(-1));
    for (const block of own) toc.push({ title: headingText(block), level: block.level, href: `${document.name}#${headingKeys.get(block)}` });
    const body = document.blocks.map((block, index) => kindle ? kindleWrite(block, document.blocks[index - 1]) : write(block)).filter(Boolean);
    // Notes last: writing the text above has set where each one is called from.
    const end = kindle ? kindleNotes(document.notes) : noteList(document.notes);
    return { name: document.name, title: name, body: [...body, end].filter(Boolean).join("\n") || "<p></p>" };
  });
  if (!written.length) written.push({ name: "part-001.xhtml", title, body: "<p></p>" });
  // The pages before the first heading must be reachable too.
  if (toc.length && blocks[0] !== headings[0]) toc.unshift({ title: title || headingText(headings[0]), level: Math.min(...toc.map(({ level }) => level)), href: written[0].name });

  const visual = pictures > 0;
  return {
    title, author: cleanText(book.author || model.author), language, documents: written, css: kindle ? kindleCss : css + fonts.css(), toc, files: new Map([...files, ...fonts.files]),
    accessibility: {
      modes: visual ? ["textual", "visual"] : ["textual"],
      sufficient: !visual || !missingAlt ? ["textual"] : ["textual,visual"],
      features: ["displayTransformability", ...(toc.length ? ["structuralNavigation", "tableOfContents"] : []), ...(visual && !missingAlt ? ["alternativeText"] : [])],
      summary: tables || toc.length ? text.summary : text.summary.replace(/(?<=\.) .*/u, ""),
    },
  };
}

export function writeFlowEpub(model, book, { now, id, kindle = false, painted } = {}) {
  return packageEpub({ ...renderBook(model, book, { kindle, painted }), layout: kindle ? "reflowable" : "flow", now, id });
}
