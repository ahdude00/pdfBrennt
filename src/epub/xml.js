// Text, links and drawings from a PDF are untrusted. Everything the EPUB writers put into a
// document passes through here first.

// Control characters, lone surrogates and noncharacters: XML or HTML does not allow them.
const forbidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufdd0-\ufdef\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|[\ud83f\ud87f\ud8bf\ud8ff\ud93f\ud97f\ud9bf\ud9ff\uda3f\uda7f\udabf\udaff\udb3f\udb7f\udbbf\udbff][\udffe\udfff]/g;
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export const cleanText = value => String(value ?? "").replace(/\r\n?/g, "\n").replace(forbidden, "");
export const escapeXml = value => cleanText(value).replace(/[&<>"]/g, character => entities[character]);

// Returns a link that is safe to open and valid in an EPUB, or null.
export function safeUrl(value) {
  let url;
  try { url = new URL(cleanText(value).trim()); } catch { return null; }
  if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
  if (url.protocol === "mailto:" ? !/^[^@\s]+@[^@\s]+$/u.test(url.pathname) : !url.hostname) return null;
  // Browsers accept a few characters that EPUBCheck reports, brackets outside the host among them.
  const start = url.href.length - (url.pathname + url.search + url.hash).length;
  const rest = url.href.slice(start)
    .replace(/%(?![\da-f]{2})/giu, "%25")
    .replace(/[^\w\-.~:/?#@!$&'()*+,;=%]/gu, encodeURIComponent);
  const hash = rest.indexOf("#") + 1;
  return url.href.slice(0, start) + (hash ? rest.slice(0, hash) + rest.slice(hash).replaceAll("#", "%23") : rest);
}

// Clips, masks, gradients and patterns stand beside the items of a page (`page.defs`), because
// many items share them. Returns those that `svg` needs, each once; `find` looks up an id.
export function definitionsFor(svg, find) {
  const found = new Map();
  const waiting = [svg];
  while (waiting.length) {
    for (const [, id] of waiting.pop().matchAll(/url\(#([\w-]+)\)/g)) {
      const definition = found.has(id) ? null : find(id);
      if (!definition) continue;
      found.set(id, definition);
      waiting.push(definition);
    }
  }
  return found.size ? `<defs>${[...found.values()].join("")}</defs>` : "";
}

const drawingElements = new Set(("g path text tspan image rect circle ellipse line polyline polygon clipPath mask defs use pattern "
  + "linearGradient radialGradient stop symbol filter feColorMatrix feComponentTransfer feFuncR feFuncG feFuncB feFuncA").split(" "));
const reference = /url\(\s*(['"]?)([^)]*?)\1\s*\)/g;
const badEntity = /&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-f]{1,6});)/gi;

function cleanEscaped(value) {
  return cleanText(value).replace(badEntity, "&amp;").replace(/</g, "&lt;")
    .replace(/&#(x?)([\da-f]+);/gi, (match, hex, digits) => {
      const code = parseInt(digits, hex ? 16 : 10);
      return code > 0x10ffff ? "" : escapeXml(String.fromCodePoint(code));
    });
}

// Rebuilds an SVG fragment from known elements only, always well-formed. `newId` names every
// id, so fragments never collide in a document; `image` turns the name of an image into its
// address (or null), `font` turns a font class into the class to write. `shared` holds the new
// names of ids outside this fragment.
export function cleanSvg(source, { newId, image, font, shared = new Map(), ids = new Map() }) {
  const written = new Set();
  for (const [, id] of source.matchAll(/\sid\s*=\s*["']([^"']*)["']/g)) ids.set(id, newId());
  const link = value => {
    const id = value[0] === "#" ? ids.get(value.slice(1)) ?? shared.get(value.slice(1)) : null;
    return id ? `#${id}` : null;
  };
  const start = /<(\/?)([A-Za-z][\w:.-]*)/y;
  const attribute = /\s*([A-Za-z_][\w:.-]*)\s*=\s*(["'])/y;
  const open = [];
  let output = "";
  let skipped = 0; // depth inside an element that is left out
  let index = 0;
  while (index < source.length) {
    const next = source.indexOf("<", index);
    const text = source.slice(index, next < 0 ? source.length : next);
    if (text && !skipped) output += cleanEscaped(text).replace(/>/g, "&gt;");
    if (next < 0) break;
    start.lastIndex = next;
    const match = start.exec(source);
    if (!match) {
      // A comment, a declaration or a stray sign.
      const end = source.startsWith("<!--", next) ? source.indexOf("-->", next) + 2 : source.indexOf(">", next);
      if (end < next) break;
      index = end + 1;
      continue;
    }
    index = start.lastIndex;
    let attributes = "";
    for (;;) {
      attribute.lastIndex = index;
      const found = attribute.exec(source);
      if (!found) break;
      const end = source.indexOf(found[2], attribute.lastIndex);
      if (end < 0) break;
      index = end + 1;
      const name = found[1];
      let value = cleanEscaped(source.slice(attribute.lastIndex, end)).replace(/"/g, "&quot;").replace(/>/g, "&gt;");
      if (/^on|^xmlns/i.test(name) || (name.includes(":") && !["xlink:href", "xml:space"].includes(name))) continue;
      if (name === "id") {
        value = ids.get(value) ?? "";
        if (!skipped && drawingElements.has(match[2])) written.add(value);
      } else if (name === "href" || name === "xlink:href") {
        value = match[2] === "image" ? (value.startsWith("images/") ? image(value.slice(7)) : null) : link(value);
      } else if (name === "class") {
        value = value.split(/\s+/).map(item => item.startsWith("f-") ? font(item.slice(2)) : "").filter(Boolean).join(" ");
      } else if (name === "style" && /[\\@]|url|expression|import/i.test(value)) value = null;
      else if (/url\s*\(/i.test(value)) {
        value = value.replace(reference, (whole, quote, target) => link(target) ? `url(${link(target)})` : "none");
        if (/url\s*\((?!#)/i.test(value)) value = null;
      }
      // Older reading systems only know the prefixed name.
      if (value) attributes += ` ${name === "href" ? "xlink:href" : name}="${value}"`;
    }
    const end = source.indexOf(">", index);
    const empty = end > 0 && source[end - 1] === "/";
    index = end < 0 ? source.length : end + 1;
    const [, closing, name] = match;
    if (closing) {
      if (skipped) skipped -= 1;
      else if (open.at(-1) === name) output += `</${open.pop()}>`;
    } else if (skipped || !drawingElements.has(name)) {
      if (!empty) skipped += 1;
    } else {
      output += `<${name}${attributes}${empty ? "/" : ""}>`;
      if (!empty) open.push(name);
    }
  }
  while (open.length) output += `</${open.pop()}>`;
  // A reference to an element that was left out would hide what refers to it.
  for (const id of ids.values()) {
    if (!written.has(id)) output = output.replaceAll(`url(#${id})`, "none").replaceAll(` xlink:href="#${id}"`, "");
  }
  return output;
}

// The same for the fragments of one drawing or page, with the definitions they share before them.
export function cleanDrawing(fragments, find, options) {
  const shared = new Map();
  const definitions = definitionsFor(fragments.join("\n"), find);
  const start = definitions && `${cleanSvg(definitions, { ...options, ids: shared })}\n`;
  return start + fragments.map(fragment => cleanSvg(fragment, { ...options, shared })).join("\n");
}

export function dataUrl({ type, bytes }) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}
