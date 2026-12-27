// Small hand-made pages in the shape extract.js returns, for the tests of the layout.
import { buildBook } from "../../src/epub/layout/index.js";

const widths = { mono: 0.6, wide: 0.5 };

// A piece of text. Its letters are evenly wide, so every place on the page is easy to work out.
export function text(content, x, base, options = {}) {
  const { size = 10, width, mono = false, font = mono ? "mono" : options.bold ? "bold" : "serif", ...rest } = options;
  const letter = width ? width / content.length : size * (mono ? widths.mono : widths.wide);
  return { type: "text", text: content, box: [x, base - size * 0.75, x + letter * content.length, base + size * 0.22], base, start: [x, base], size, angle: 0,
    font, bold: false, italic: false, mono, color: "#000000", invisible: false, mark: null,
    chars: [...content].map((_, index) => index * letter), svg: `<text x="${x}" y="${base}" class="f-${font}" font-size="${size}">${content.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`, ...rest };
}

export function rectangle(box, { fill = null, stroke = null } = {}) {
  const [x0, y0, x1, y1] = box;
  return { type: "path", box, fill, stroke, width: 0.5, mark: null, svg: `<path d="M${x0} ${y0}H${x1}V${y1}H${x0}Z" fill="${fill || "none"}"${stroke ? ` stroke="${stroke}"` : ""}/>` };
}

export function line(x0, y0, x1, y1) {
  return { type: "path", box: [x0 - 0.25, y0 - 0.25, x1 + 0.25, y1 + 0.25], fill: null, stroke: "#000000", width: 0.5, mark: null, svg: `<path d="M${x0} ${y0}${y0 === y1 ? `H${x1}` : x0 === x1 ? `V${y1}` : `L${x1} ${y1}`}" fill="none" stroke="#000000"/>` };
}

export function curve(box, fill = "#336699") {
  const [x0, y0, x1, y1] = box;
  return { type: "path", box, fill, stroke: null, width: 0, mark: null, svg: `<path d="M${x0} ${y0}C${x1} ${y0} ${x1} ${y1} ${x0} ${y1}Z" fill="${fill}"/>` };
}

export const image = (name, box) => ({ type: "image", name, box, mark: null, svg: `<image href="images/${name}" x="${box[0]}" y="${box[1]}" width="${box[2] - box[0]}" height="${box[3] - box[1]}"/>` });

export const fonts = new Map([
  ["serif", { name: "Serif", data: null, bold: false, italic: false, mono: false, serif: true }],
  ["bold", { name: "Serif-Bold", data: null, bold: true, italic: false, mono: false, serif: true }],
  ["mono", { name: "Courier", data: null, bold: false, italic: false, mono: true, serif: false }],
  ["symbol", { name: "Symbol", data: null, bold: false, italic: false, mono: false, serif: true }],
  ["math", { name: "ABCDEF+CMMI10", data: null, bold: false, italic: true, mono: false, serif: true }],
]);

// pages: lists of items, or { items, links, structure, width, height }.
export function makeModel(pages, options = {}) {
  const images = new Map();
  const list = pages.map((page, index) => ({ number: index + 1, width: 400, height: 600, links: [], structure: null, ...(Array.isArray(page) ? { items: page } : page) }));
  for (const { items } of list) for (const item of items) if (item.type === "image") images.set(item.name, { width: 100, height: 100, type: "image/png", bytes: new Uint8Array(1) });
  return { title: null, author: null, language: null, outline: [], fonts, images, warnings: [], ...options, pages: list };
}

const words = "sabah erken saatte yola çıkan adam uzun bir süre hiç konuşmadan yürüdü ve sonra durup denize baktı çünkü orada eski bir gemi yavaşça limana giriyordu".split(" ");

// A paragraph of justified lines, 50 letters of 5 points each between x = 50 and x = 300.
export function paragraph(base, lines, { x = 50, letters = 50, step = 12, indent = 0, last = 0.5, seed = 0, end = ".", size = 10, open = false, ...rest } = {}) {
  const full = letters * size * 0.5;
  let at = seed;
  return Array.from({ length: lines }, (_, index) => {
    const isLast = index === lines - 1 && !open;
    const first = index === 0 ? indent : 0;
    const wanted = Math.round((letters - first / (size * 0.5)) * (isLast ? last : 1));
    let content = "";
    while (content.length < wanted - 3) content += `${content ? " " : ""}${words[at++ % words.length]}`;
    content = content.slice(0, wanted).trim();
    if (index === 0) content = content[0].toLocaleUpperCase("tr") + content.slice(1);
    if (isLast) content = `${content.slice(0, -1)}${end}`;
    return text(content, x + first, base + index * step, { size, width: isLast ? undefined : full - first, ...rest });
  });
}

export const layout = (pages, options) => buildBook(makeModel(pages, options));
export const plain = runs => (runs || []).map(run => run.text).join("");
export const kinds = book => book.blocks.map(block => block.type === "heading" ? `h${block.level}` : block.type).join(" ");
export const of = (book, type) => book.blocks.filter(block => block.type === type);
export const texts = (book, type) => of(book, type).map(block => plain(block.runs));
