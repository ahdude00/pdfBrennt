// The start of the book as one HTML file for a sandboxed iframe. It holds everything it shows,
// loads nothing, runs nothing and has no working links.
import { collectFonts, definitionFinder, renderBook, runLists } from "./flow.js";
import { isLanguage } from "./package.js";
import { cleanDrawing, dataUrl, definitionsFor, escapeXml } from "./xml.js";

const policy = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const largest = 6_000_000; // characters, so that the page stays quick on a phone

const dataSize = bytes => Math.ceil(bytes.length / 3) * 4;

const document = ({ language, title, css, body }) => `<!DOCTYPE html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeXml(title)}</title>
<style>
${css}</style>
</head>
<body>
${body}
</body>
</html>
`;

// Quotes in the text of the book are escaped, so only our own addresses match.
const withData = (source, files) => source
  .replace(/(src|xlink:href)="(images\/[\w.-]+)"/g, (match, name, path) => files.has(path) ? `${name}="${dataUrl(files.get(path))}"` : match)
  .replace(/url\((fonts\/[\w.-]+)\)/g, (match, path) => files.has(path) ? `url(${dataUrl(files.get(path))})` : match);

/** `limit` is the number of blocks (paragraphs, lists, pictures …), `size` the most characters
 *  of HTML. `kindle` and `painted` as in writeFlowEpub. */
export function previewFlow(model, book, { limit = 120, size = largest, kindle = false, painted = new Map() } = {}) {
  const omit = new Map();
  const seen = new Set();
  let room = size * 0.9;
  const cost = names => names.reduce((sum, name) => sum + (seen.has(name) || !model.images.has(name) ? 0 : dataSize(model.images.get(name).bytes)), 0);
  const fontCost = ids => ids.reduce((sum, id) => sum + (seen.has(`font ${id}`) ? 0 : dataSize(model.fonts.get(id)?.data ?? [])), 0);
  const drawingSize = svg => svg.length + definitionsFor(svg, findDefinition).length;
  const blocks = [];
  const notes = new Map(book.blocks.filter(({ type }) => type === "note").map(block => [block.id, block]));
  const wanted = new Set();
  const findDefinition = definitionFinder(model);
  let more = false;
  let drawings = 0;
  for (const block of book.blocks) {
    if (block.type === "note") continue;
    // A Kindle book holds the painted picture in place of the drawing with its fonts and images.
    const painting = kindle && block.type === "drawing";
    if (painting) drawings += 1;
    const names = painting ? [] : block.type === "image" ? [block.name] : block.type === "drawing" ? block.images : [];
    const ids = block.type === "drawing" && !painting ? block.fonts : [];
    // Everything but the picture data, roughly: markup is a small multiple of the text.
    const text = JSON.stringify(block, (key, value) => key === "svg" ? value.join("").length : value).length * 2;
    if (blocks.length >= limit || text > room) {
      more = true;
      break;
    }
    room -= text;
    const picture = painting ? dataSize(painted.get(`drawing-${drawings}`)?.bytes ?? []) : cost(names) + fontCost(ids) + (block.type === "drawing" ? drawingSize(block.svg.join("")) * 1.2 : 0);
    if (picture > room) omit.set(block, "Resim önizlemeye sığmadı, kitapta yer alıyor");
    else {
      room -= picture;
      names.forEach(name => seen.add(name));
      ids.forEach(id => seen.add(`font ${id}`));
    }
    blocks.push(block);
    for (const runs of runLists(block)) for (const { note } of runs) if (notes.has(note)) wanted.add(note);
  }
  for (const id of wanted) blocks.push(notes.get(id));
  const { language, title, css, documents, files } = renderBook(model, { ...book, blocks }, { inert: true, omit, kindle, painted });
  const body = documents.map(part => part.body).join("\n");
  const frame = "html{color:#1d2925;background:#fff}body{max-width:36em;margin:0 auto;padding:1.2em 1.1em 2em;font:1.05em/1.55 Georgia,\"Times New Roman\",serif}"
    + "a{text-decoration:underline}p.more{margin-top:2em;text-align:center;font:.85em/1.5 system-ui,sans-serif;text-indent:0;opacity:.75}\n";
  return document({
    language, title: title || "Önizleme",
    css: withData(css, files) + frame,
    body: `${withData(body, files)}${more ? '\n<p class="more" lang="tr">Önizleme burada bitiyor. Kitabın devamı dosyada.</p>' : ""}`,
  });
}

/** `limit` is the number of pages. */
export function previewFixed(model, { limit = 6, size = largest } = {}) {
  const fonts = collectFonts(model.fonts);
  const files = new Map();
  let nextId = 0;
  let room = size * 0.9;
  let missing = false;
  const image = name => {
    const found = model.images.get(name);
    if (!found) return null;
    const path = `images/image-${[...model.images.keys()].indexOf(name) + 1}`;
    if (!files.has(path)) {
      if (dataSize(found.bytes) > room) {
        missing = true;
        return null;
      }
      room -= dataSize(found.bytes);
      files.set(path, found);
    }
    return path;
  };
  const pages = [];
  const seen = new Set();
  for (const { width, height, items, defs } of model.pages.slice(0, limit)) {
    const content = items.map(({ svg }) => svg).join("\n");
    const find = id => defs?.get(id);
    const source = definitionsFor(content, find) + content;
    const names = [...new Set([...source.matchAll(/<image href="images\/([^"]+)"/g)].map(([, name]) => name))].filter(name => !seen.has(name) && model.images.has(name));
    const pictures = names.reduce((sum, name) => sum + dataSize(model.images.get(name).bytes), 0);
    // A page without its pictures would look empty, so the preview ends before it. Only the
    // first page is shown in any case, with a sentence about what is not there.
    if (pages.length && source.length + pictures > room) break;
    names.forEach(name => seen.add(name));
    const body = source.length > room ? "" : cleanDrawing(items.map(({ svg }) => svg), find, { newId: () => `s${nextId += 1}`, image, font: fonts.classOf });
    if (!body && source) missing = true;
    room -= body.length;
    pages.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${Number(width)} ${Number(height)}">\n${body}\n</svg>`);
    if (missing) break;
  }
  const more = model.pages.length > pages.length;
  return document({
    language: isLanguage(model.language) ? model.language : "tr", title: model.title || "Önizleme",
    css: `${withData(fonts.css(), fonts.files)}html{background:#edf0ee}body{margin:0;padding:8px}
svg{display:block;width:100%;max-width:60em;height:auto;margin:0 auto 12px;background:#fff;box-shadow:0 1px 4px #0003}
svg text{white-space:pre;font-kerning:none;font-variant-ligatures:none}
p{font:14px/1.5 system-ui,sans-serif;text-align:center;color:#33413c}\n`,
    body: `${withData(pages.join("\n"), files)}${missing ? '\n<p lang="tr">Bu sayfanın resimleri önizlemeye sığmadı, kitapta yer alıyor.</p>' : ""}${more ? '\n<p lang="tr">Önizleme burada bitiyor. Kitabın devamı dosyada.</p>' : ""}`,
  });
}
