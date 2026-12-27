// Puts finished documents into an EPUB 3.3 file. Both the flowing and the fixed layout use it.
// The same input always gives the same bytes when `now` is given.
import { strToU8, zipSync } from "fflate";
import { cleanText, escapeXml } from "./xml.js";

const mimetype = "application/epub+zip";
const reserved = ["nav.xhtml", "toc.ncx", "package.opf", "style.css"];
const words = {
  tr: { untitled: "Adsız belge", contents: "İçindekiler", start: "Başlangıç" },
  en: { untitled: "Untitled document", contents: "Contents", start: "Start" },
};
const rightToLeft = /^(ar|arc|ckb|dv|fa|he|ps|sd|ug|ur|yi)\b/iu;

const oneLine = value => cleanText(value).replace(/\s+/gu, " ").trim();
const shorten = value => value.length > 300 ? `${value.slice(0, 299).replace(/[\ud800-\udbff]$/u, "").trimEnd()}…` : value;
export const isLanguage = value => typeof value === "string" && /^[a-z]{2,3}(-[a-z\d]{2,8})*$/iu.test(value);
// The words we add ourselves: English in an English book, Turkish otherwise.
export const wordsFor = (language, table) => table[/^en\b/iu.test(language ?? "") ? "en" : "tr"];

// A document in the EPUB. `body` is finished XHTML.
function page({ title, body, viewport }, language) {
  const size = viewport ? `<meta name="viewport" content="width=${Math.max(1, Math.round(viewport.width))}, height=${Math.max(1, Math.round(viewport.height))}"/>\n` : "";
  const direction = rightToLeft.test(language) ? ' dir="rtl"' : "";
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}"${direction}>
<head>
<meta charset="utf-8"/>
<title>${escapeXml(title)}</title>
${size}<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${body}
</body>
</html>
`;
}

// [{ title, level, href }] → a tree. A level that skips one still nests only one step deeper.
function nest(toc) {
  const root = { level: -Infinity, children: [] };
  const path = [root];
  for (const { title, level, href } of toc) {
    const entry = { title: shorten(oneLine(title)) || "…", level, href, children: [] };
    while (path.length > 1 && path.at(-1).level >= level) path.pop();
    path.at(-1).children.push(entry);
    path.push(entry);
  }
  return root.children;
}

const depth = entries => entries.length ? 1 + Math.max(...entries.map(({ children }) => depth(children))) : 0;

function navigation(entries) {
  return `<ol>\n${entries.map(({ title, href, children }) =>
    `<li><a href="${escapeXml(href)}">${escapeXml(title)}</a>${children.length ? `\n${navigation(children)}` : ""}</li>\n`).join("")}</ol>`;
}

// The contents once more for reading systems that only know EPUB 2.
function ncx(entries, { title, identifier, language }) {
  let count = 0;
  const order = new Map();
  const points = list => list.map(entry => {
    count += 1;
    if (!order.has(entry.href)) order.set(entry.href, order.size + 1);
    return `<navPoint id="n${count}" playOrder="${order.get(entry.href)}"><navLabel><text>${escapeXml(entry.title)}</text></navLabel>`
      + `<content src="${escapeXml(entry.href)}"/>${points(entry.children)}</navPoint>\n`;
  }).join("");
  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${language}">
<head>
<meta name="dtb:uid" content="${escapeXml(identifier)}"/>
<meta name="dtb:depth" content="${depth(entries)}"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${escapeXml(title)}</text></docTitle>
<navMap>
${points(entries)}</navMap>
</ncx>
`;
}

// A name made from the content: converting the same file again gives the same book, so a
// reading system keeps the reader's place.
function contentId(parts) {
  const state = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0xdeadbeef];
  const add = (value, index) => {
    const slot = index & 3;
    state[slot] = Math.imul(state[slot] ^ value ^ (state[(slot + 1) & 3] >>> 15), 0x01000193 + slot * 2);
  };
  for (const part of parts) {
    add(part.length, 0);
    if (typeof part === "string") for (let index = 0; index < part.length; index += 1) add(part.charCodeAt(index), index);
    else for (let index = 0; index < part.length; index += 1) add(part[index], index);
  }
  for (let index = 0; index < 32; index += 1) add(index, index);
  const hex = state.map(value => (value >>> 0).toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${"89ab"[parseInt(hex[16], 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function accessibilityMetadata({ modes, sufficient, features, hazards = ["none"], summary }) {
  const lines = [
    ...modes.map(value => ["accessMode", value]),
    ...sufficient.map(value => ["accessModeSufficient", value]),
    ...features.map(value => ["accessibilityFeature", value]),
    ...hazards.map(value => ["accessibilityHazard", value]),
    ...(summary ? [["accessibilitySummary", summary]] : []),
  ];
  return lines.map(([name, value]) => `<meta property="schema:${name}">${escapeXml(value)}</meta>\n`).join("");
}

/**
 * layout: "flow", "fixed", or "reflowable", which is "flow" and says so in the metadata.
 * documents: [{ name: "page-1.xhtml", title, body, viewport?: { width, height } }] in reading order.
 * toc hrefs: "page-1.xhtml" or "page-1.xhtml#id"; an empty toc points to the first document.
 * files: "images/…" and "fonts/…" next to the documents, so a body can use these paths as they are.
 * accessibility: { modes, sufficient, features, summary }, only what is true for this book.
 */
export function packageEpub({ title, author, language, layout = "flow", documents, css = "", toc = [], files = new Map(), now = new Date(), id, accessibility }) {
  const lang = isLanguage(language) ? language : "und";
  const text = wordsFor(lang, words);
  const name = shorten(oneLine(title)) || text.untitled;
  const fixed = layout === "fixed";
  if (!documents.length) throw new Error("An EPUB needs at least one document.");
  const taken = new Set(reserved);
  for (const path of [...documents.map(document => document.name), ...files.keys()]) {
    if (!/^(?:[\w-]+\/)*[\w-][\w.-]*$/.test(path) || taken.has(path.toLowerCase())) throw new Error(`Unsafe or repeated file name in the EPUB: ${path}`);
    taken.add(path.toLowerCase());
  }

  const entries = nest(toc.length ? toc : [{ title: documents.length > 1 ? text.start : name, level: 1, href: documents[0].name }]);
  const pages = documents.map(document => ({ ...document, xhtml: page({ ...document, title: oneLine(document.title) || name }, lang) }));
  const given = id ? cleanText(id).trim() : contentId([name, css, ...pages.map(({ xhtml }) => xhtml), ...[...files.values()].map(({ bytes }) => bytes)]);
  const identifier = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(given) ? `urn:uuid:${given}` : given;
  const hasFonts = [...files.values()].some(({ type }) => type.startsWith("font/"));
  const access = accessibility ?? { modes: ["textual", "visual"], sufficient: ["textual,visual"], features: toc.length ? ["tableOfContents"] : ["unknown"] };

  // Two pages side by side suit a book, not slides. The first page then stands alone on its
  // right-hand side, as in print.
  const spread = fixed && documents.every(({ viewport }) => viewport && viewport.width < viewport.height);
  const rtl = rightToLeft.test(lang);
  const item = (key, href, type, properties) => `<item id="${key}" href="${href}" media-type="${type}"${properties ? ` properties="${properties}"` : ""}/>\n`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${lang}"${hasFonts ? ' prefix="ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/"' : ""}>
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">${escapeXml(identifier)}</dc:identifier>
<dc:title>${escapeXml(name)}</dc:title>
<dc:language>${lang}</dc:language>
${oneLine(author) ? `<dc:creator>${escapeXml(shorten(oneLine(author)))}</dc:creator>\n` : ""}<meta property="dcterms:modified">${new Date(now).toISOString().slice(0, 19)}Z</meta>
${fixed ? `<meta property="rendition:layout">pre-paginated</meta>
<meta property="rendition:orientation">auto</meta>
<meta property="rendition:spread">${spread ? "auto" : "none"}</meta>
` : ""}${layout === "reflowable" ? '<meta property="rendition:layout">reflowable</meta>\n' : ""}${hasFonts ? '<meta property="ibooks:specified-fonts">true</meta>\n' : ""}${accessibilityMetadata(access)}</metadata>
<manifest>
${item("nav", "nav.xhtml", "application/xhtml+xml", "nav")}${item("ncx", "toc.ncx", "application/x-dtbncx+xml")}${item("css", "style.css", "text/css")}${
  // The bodies are escaped, so this can only be a real element.
  pages.map(({ name: path, body }, index) => item(`d${index + 1}`, path, "application/xhtml+xml", /<svg[\s>]/.test(body) ? "svg" : "")).join("")}${
  [...files].map(([path, { type }], index) => item(`r${index + 1}`, path, type)).join("")}</manifest>
<spine toc="ncx"${rtl ? ' page-progression-direction="rtl"' : ""}>
${pages.map((_, index) => `<itemref idref="d${index + 1}"${spread && index === 0 ? ` properties="page-spread-${rtl ? "left" : "right"}"` : ""}/>\n`).join("")}</spine>
</package>
`;
  const nav = page({ title: text.contents, body: `<nav epub:type="toc" role="doc-toc" id="toc">\n<h1>${text.contents}</h1>\n${navigation(entries)}\n</nav>` }, lang);

  const parts = {
    // Must come first and stay uncompressed, so that a program recognises the file by its first bytes.
    mimetype: [strToU8(mimetype), { level: 0 }],
    "META-INF/container.xml": strToU8(`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`),
    "EPUB/package.opf": strToU8(opf),
    "EPUB/nav.xhtml": strToU8(nav),
    "EPUB/toc.ncx": strToU8(ncx(entries, { title: name, identifier, language: lang })),
    "EPUB/style.css": strToU8(css || "\n"),
  };
  for (const { name: path, xhtml } of pages) parts[`EPUB/${path}`] = strToU8(xhtml);
  for (const [path, { type, bytes }] of files) parts[`EPUB/${path}`] = [bytes, { level: type.startsWith("image/") ? 0 : 6 }];
  // The date is written in local time, so this one has the same bytes in every time zone.
  return zipSync(parts, { mtime: new Date(1980, 0, 1) });
}
