// The book that keeps the layout: one document for each page of the PDF, with one SVG that holds
// real text, drawings and pictures at their places.
import { packageEpub } from "./package.js";
import { cleanText, definitionsFor, escapeXml, safeUrl } from "./xml.js";

const css = `html,body{margin:0;padding:0;background:#fff}
svg{display:block;background:#fff;-webkit-text-size-adjust:none;text-size-adjust:none}
text{white-space:pre;font-kerning:none;font-variant-ligatures:none;text-rendering:geometricPrecision}
a{text-decoration:none}
`;

// Families that readers have for fonts the PDF only names. Those marked `same` have letters of
// the same width, so the page looks as intended.
const families = [
  { name: /arial ?narrow/i, list: '"Arial Narrow","Liberation Sans Narrow"', generic: "sans-serif" },
  { name: /arial|helvet|liberation ?sans|arimo/i, list: 'Arial,Helvetica,"Liberation Sans"', generic: "sans-serif", same: true },
  { name: /courier|liberation ?mono|cousine/i, list: '"Courier New",Courier,"Liberation Mono"', generic: "monospace", same: true },
  { name: /times|liberation ?serif|tinos/i, list: '"Times New Roman",Times,"Liberation Serif"', generic: "serif", same: true },
  { name: /calibri|carlito/i, list: "Calibri,Carlito", generic: "sans-serif" },
  { name: /cambria|caladea/i, list: "Cambria,Caladea", generic: "serif" },
  { name: /georgia/i, list: "Georgia,Gelasio", generic: "serif" },
  { name: /garamond/i, list: 'Garamond,"EB Garamond"', generic: "serif" },
  { name: /palatino|palladio|book ?antiqua/i, list: 'Palatino,"Palatino Linotype","Book Antiqua"', generic: "serif" },
  { name: /verdana|dejavu ?sans/i, list: 'Verdana,"DejaVu Sans"', generic: "sans-serif" },
  { name: /tahoma/i, list: "Tahoma,Verdana", generic: "sans-serif" },
  { name: /trebuchet/i, list: '"Trebuchet MS"', generic: "sans-serif" },
  { name: /consolas|menlo|monaco/i, list: "Consolas,Menlo,Monaco", generic: "monospace" },
];

function familyOf(font) {
  const name = font.name.replace(/[-_,]/g, " ");
  return families.find(family => family.name.test(name))
    ?? { list: "", generic: font.mono ? "monospace" : font.serif ? "serif" : "sans-serif" };
}

function fontRules(id, font, files) {
  if (font.data) {
    const opentype = font.data[0] === 0x4f; // "OTTO"
    const path = `fonts/${id}.${opentype ? "otf" : "ttf"}`;
    files.set(path, { type: opentype ? "font/otf" : "font/ttf", bytes: font.data });
    return `@font-face{font-family:"f-${id}";src:url(${path})}\n.f-${id}{font-family:"f-${id}"}\n`;
  }
  const { list, generic } = familyOf(font);
  return `.f-${id}{font-family:${list ? `${list},` : ""}${generic}${font.bold ? ";font-weight:bold" : ""}${font.italic ? ";font-style:italic" : ""}}\n`;
}

// A clip that goes around the whole piece.
const clipped = /^(<g clip-path="url\(#\w+\)">)([^]*)<\/g>$/;

// Neighbours with the same clip share one group, which keeps charts with thousands of points
// small.
function shareClips(pieces) {
  let result = "";
  let open = null;
  const close = () => {
    if (open) result += `${open.gap}${open.start}${shareClips(open.inner)}</g>`;
    open = null;
  };
  for (const { gap, svg } of pieces) {
    const [, start, inner] = clipped.exec(svg) ?? [];
    if (start && balanced(inner)) {
      if (open?.start !== start) close();
      open ??= { start, gap, inner: [] };
      open.inner.push({ gap: open.inner.length ? gap : "", svg: inner });
    } else {
      close();
      result += gap + svg;
    }
  }
  close();
  return result;
}

function balanced(svg) {
  let depth = 0;
  for (const [tag] of svg.matchAll(/<\/?g[ >]/g)) {
    depth += tag[1] === "/" ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

// Whether a text goes on where the other one stopped, without a space between them.
function continues(before, item) {
  if (before?.type !== "text" || item.type !== "text" || before.angle !== item.angle) return false;
  const size = Math.max(before.size, item.size);
  if (item.angle) return Math.hypot(...continuation(before, item)) < size * 0.13;
  const gap = item.box[0] - before.box[2];
  return Math.abs(item.base - before.base) < size * 0.5 && gap < size * 0.13 && gap > -size * 0.5;
}

function continuation(before, item) {
  const angle = before.angle * Math.PI / 180;
  const length = Math.abs(Math.cos(angle)) > 0.9 ? before.box[2] - before.box[0] : before.box[3] - before.box[1];
  return [item.start[0] - before.start[0] - Math.cos(angle) * length, item.start[1] - before.start[1] - Math.sin(angle) * length];
}

const inside = (outer, box) => {
  const x = (box[0] + box[2]) / 2;
  const y = (box[1] + box[3]) / 2;
  return x > outer[0] && x < outer[2] && y > outer[1] && y < outer[3] && box[0] > outer[0] - 3 && box[2] < outer[2] + 3;
};

// What the PDF says about its pictures, by marked content.
function descriptions(node, found = new Map(), alt = null) {
  if (!node) return found;
  if (node.id) {
    if (alt) found.set(node.id, alt);
    return found;
  }
  for (const child of node.children ?? []) descriptions(child, found, node.alt ?? alt);
  return found;
}

function pageSvg(page, pageCount) {
  const links = page.links.map(link => ({
    box: link.box,
    href: link.url ? safeUrl(link.url) : link.page >= 1 && link.page <= pageCount ? `page-${link.page}.xhtml` : null,
    used: false,
  })).filter(({ href }) => href);
  const alts = descriptions(page.structure);
  const pieces = [];
  let before = null;
  for (const item of page.items) {
    const alt = item.type === "image" && item.mark ? alts.get(item.mark) : null;
    const picture = `<image${alt ? ` role="img" aria-label="${escapeXml(alt).replace(/\s+/g, " ")}"` : ""} xlink:href=`;
    // Older readers only know the prefixed name. A function, because "$" has a meaning in a text.
    const finish = text => text.replaceAll("<image href=", () => picture);
    let svg = finish(item.svg);
    // The link goes around the text it belongs to, so that it is read as one.
    const link = item.type === "path" ? null : links.find(({ box }) => inside(box, item.box));
    if (link) {
      link.used = true;
      svg = `<a xlink:href="${escapeXml(link.href)}">${svg}</a>`;
    }
    // Texts of their own stay apart for the search of a reader.
    const gap = continues(before, item) ? "" : "\n";
    const last = pieces.at(-1);
    if (!link && item.group && last?.group?.id === item.group.id) {
      // The same transparent group goes on; see `group` in extract.js.
      last.svg = last.svg.slice(0, -item.group.foot) + gap + finish(item.svg.slice(item.group.head));
    } else pieces.push({ gap, svg, group: link ? null : item.group });
    if (item.type === "text") before = item;
  }
  const areas = links.filter(({ used }) => !used).map(({ box, href }) =>
    `\n<a xlink:href="${escapeXml(href)}" aria-label="${escapeXml(href)}"><rect x="${box[0]}" y="${box[1]}" width="${round(box[2] - box[0])}" height="${round(box[3] - box[1])}" fill-opacity="0"/></a>`);
  const body = shareClips(pieces);
  const defs = definitionsFor(body, key => page.defs?.get(key)).replaceAll("<image href=", "<image xlink:href=");
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${page.width} ${page.height}" width="${Math.round(page.width)}" height="${Math.round(page.height)}">${cleanText(defs + body + areas.join(""))}</svg>`;
}

const round = value => Math.round(value * 100) / 100;

export function writeFixedEpub(model, { now, id } = {}) {
  const files = new Map();
  const warnings = [];
  const shown = new Set(); // Fonts that can be seen somewhere.
  for (const page of model.pages) {
    const foreign = new Set();
    for (const item of page.items) {
      if (item.type !== "text" || item.invisible) continue;
      shown.add(item.font);
      const font = model.fonts.get(item.font);
      if (font && !font.data && !font.drawings && font.name && !familyOf(font).same) foreign.add(font.name);
    }
    for (const name of foreign) warnings.push({ code: "substitute", page: page.number, detail: name });
  }
  let rules = css;
  for (const [fontId, font] of model.fonts) rules += fontRules(fontId, shown.has(fontId) ? font : { ...font, data: null }, files);

  const documents = model.pages.map(page => ({
    name: `page-${page.number}.xhtml`, title: `${page.number}`, svg: true,
    viewport: { width: Math.round(page.width), height: Math.round(page.height) },
    body: pageSvg(page, model.pages.length),
  }));
  const used = new Set(documents.flatMap(({ body }) => [...body.matchAll(/xlink:href="images\/([^"]+)"/g)].map(([, name]) => name)));
  for (const [name, { type, bytes }] of model.images) if (used.has(name)) files.set(`images/${name}`, { type, bytes });

  const turkish = !/^en/i.test(model.language ?? "");
  const outline = model.outline.filter(({ page }) => page >= 1 && page <= model.pages.length);
  const toc = outline.length
    ? outline.map(({ title, level, page }) => ({ title, level, href: `page-${page}.xhtml` }))
    : model.pages.map(({ number }) => ({ title: `${turkish ? "Sayfa" : "Page"} ${number}`, level: 1, href: `page-${number}.xhtml` }));
  const bytes = packageEpub({
    title: model.title, author: model.author, language: model.language, layout: "fixed", documents, css: rules, toc, files, now, id,
  });
  return { bytes, warnings };
}
