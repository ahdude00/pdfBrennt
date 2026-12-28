// Looks for text of the source that did not get into the Markdown. It reads the source on its own
// and knows nothing about how the text was written, so a mistake there cannot hide here.

const tokens = text => text.normalize("NFKC").toLocaleLowerCase("tr").match(/[\p{L}\p{N}]+/gu) ?? [];

// Marks and tags stand between letters that belong together.
const bare = markdown => markdown.replace(/\[\^[^\]]+\]:?/g, "").replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ").replace(/\]\([^)]*\)/g, "] ")
  .replace(/<\/?(?:b|i|s|sup|sub|code|a)\b[^>]*>/g, "").replace(/<[^>]*>/g, " ").replace(/&(amp|lt|gt);/g, " ").replace(/[*~`\\]/g, "");

// Returns the texts that are missing. The words have to be there, and mostly in their order.
export function missingTexts(markdown, texts) {
  const words = tokens(bare(markdown));
  const known = new Set(words);
  const triples = new Set();
  for (let index = 2; index < words.length; index += 1) triples.add(`${words[index - 2]} ${words[index - 1]} ${words[index]}`);
  const missing = new Set();
  for (const text of texts) {
    const own = tokens(text);
    if (!own.length || missing.has(text)) continue;
    if (own.some(word => !known.has(word))) missing.add(text);
    else if (own.length > 4) {
      let found = 0;
      for (let index = 2; index < own.length; index += 1) if (triples.has(`${own[index - 2]} ${own[index - 1]} ${own[index]}`)) found += 1;
      if (found < (own.length - 2) / 2) missing.add(text);
    }
  }
  return [...missing];
}

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decodeXml = text => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) => {
  const code = hex ? parseInt(hex, 16) : decimal ? Number(decimal) : null;
  if (code === null) return Object.hasOwn(entities, name) ? entities[name] : all;
  return code <= 0x10ffff ? String.fromCodePoint(code) : "";
});

// The paragraphs of a part of an Office file. Older programs get a second copy of new kinds of
// drawings, which is left out. `prefix` is w for Word and a for the rest.
export function paragraphsOf(xml, prefix) {
  const source = xml.replace(/<mc:Fallback\b[^>]*>[^]*?<\/mc:Fallback>/g, "");
  const texts = [];
  let text = "";
  const pattern = new RegExp(`<(/?)${prefix}:p(?=[\\s>/])[^>]*>|<${prefix}:(?:tab|br|cr)\\b[^>]*>|<${prefix}:t(?:\\s[^>]*)?>([^<]*)</${prefix}:t>`, "g");
  const flush = () => {
    if (text.trim()) texts.push(text.replace(/\s+/g, " ").trim());
    text = "";
  };
  for (const [tag, , part] of source.matchAll(pattern)) {
    if (part !== undefined) text += decodeXml(part);
    else if (new RegExp(`^</?${prefix}:p[\\s>/]`).test(tag)) flush();
    else text += " ";
  }
  flush();
  return texts;
}
