// The fonts of a PDF as fonts for an EPUB. pdf.js gives every glyph a private character; here a
// font gets a new character map with the real letters, so that the text of the book stays text.
// A glyph that stands for several letters ("fi") or a second shape of a letter is reached through
// a stylistic set (GSUB): the text holds the letters, the reader draws the glyph. Readers without
// that support show the plain letters instead.

const featureTags = [
  ...Array.from({ length: 20 }, (_, index) => `ss${String(index + 1).padStart(2, "0")}`),
  ...Array.from({ length: 99 }, (_, index) => `cv${String(index + 1).padStart(2, "0")}`),
];

// --- Font files ---

export class SfntReader {
  constructor(data) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.length);
    this.tables = new Map();
    for (let index = 0; index < this.view.getUint16(4); index += 1) {
      const at = 12 + index * 16;
      const tag = String.fromCharCode(...data.subarray(at, at + 4));
      const offset = this.view.getUint32(at + 8);
      this.tables.set(tag, data.subarray(offset, offset + this.view.getUint32(at + 12)));
    }
  }

  #table(tag) {
    const bytes = this.tables.get(tag);
    return bytes?.length ? new DataView(bytes.buffer, bytes.byteOffset, bytes.length) : null;
  }

  get glyphCount() {
    return this.#table("maxp")?.getUint16(4) ?? 0;
  }

  // Character code → glyph.
  characters() {
    const glyphs = new Map();
    const view = this.#table("cmap");
    for (let index = 0; view && index < view.getUint16(2); index += 1) {
      const at = view.getUint32(8 + index * 8);
      const format = view.getUint16(at);
      if (format === 12) {
        for (let group = 0; group < view.getUint32(at + 12); group += 1) {
          const from = view.getUint32(at + 16 + group * 12);
          const to = view.getUint32(at + 20 + group * 12);
          const first = view.getUint32(at + 24 + group * 12);
          for (let code = from; code <= to && code <= 0x10ffff; code += 1) glyphs.set(code, first + code - from);
        }
      } else if (format === 4) {
        const segments = view.getUint16(at + 6) / 2;
        for (let segment = 0; segment < segments; segment += 1) {
          const end = view.getUint16(at + 14 + segment * 2);
          const start = view.getUint16(at + 16 + (segments + segment) * 2);
          const delta = view.getUint16(at + 16 + (segments * 2 + segment) * 2);
          const place = at + 16 + (segments * 3 + segment) * 2;
          const range = view.getUint16(place);
          for (let code = start; code <= end && code < 0xffff; code += 1) {
            const position = place + range + (code - start) * 2;
            if (range && position + 2 > view.byteLength) break;
            const glyph = range ? view.getUint16(position) : code;
            if (glyph || !range) glyphs.set(code, (glyph + delta) & 0xffff);
          }
        }
      }
    }
    return glyphs;
  }

  // pdf.js puts fonts of its own in the place of some that are not embedded. A reader has better
  // ones for those names.
  isStandIn(name) {
    const text = tag => String.fromCharCode(...(this.tables.get(tag) ?? []).slice(0, 3000)).replaceAll("\0", "");
    return /Chrom(Serif|Fixed|Symbol|Dingbats|Sans)OTF/.test(text("CFF ")) || (!/liberation/i.test(name) && /Liberation Sans/.test(text("name")));
  }

  // What the file itself says about its style. pdf.js only reports the style of missing fonts.
  style() {
    const head = this.#table("head");
    const os2 = this.#table("OS/2");
    const post = this.#table("post");
    const macStyle = head && head.byteLength >= 46 ? head.getUint16(44) : 0;
    const angle = post && post.byteLength >= 8 ? post.getInt32(4) / 65536 : 0;
    return {
      bold: Boolean(macStyle & 1) || (os2 ? os2.getUint16(4) >= 600 && os2.getUint16(4) <= 1000 : false),
      italic: Boolean(macStyle & 2) || (Math.abs(angle) > 2 && Math.abs(angle) < 45),
    };
  }
}

function checksum(bytes) {
  let sum = 0;
  for (let index = 0; index < bytes.length; index += 4) {
    sum = (sum + ((bytes[index] << 24) | ((bytes[index + 1] ?? 0) << 16) | ((bytes[index + 2] ?? 0) << 8) | (bytes[index + 3] ?? 0))) >>> 0;
  }
  return sum;
}

export function buildSfnt(version, tables) {
  const entries = [...tables].sort(([a], [b]) => (a < b ? -1 : 1));
  const size = entries.reduce((sum, [, bytes]) => sum + ((bytes.length + 3) & ~3), 12 + entries.length * 16);
  const data = new Uint8Array(size);
  const view = new DataView(data.buffer);
  const power = Math.floor(Math.log2(entries.length));
  view.setUint32(0, version);
  view.setUint16(4, entries.length);
  view.setUint16(6, 16 << power);
  view.setUint16(8, power);
  view.setUint16(10, (entries.length << 4) - (16 << power));
  let offset = 12 + entries.length * 16;
  let head = 0;
  for (const [index, [tag, bytes]] of entries.entries()) {
    const at = 12 + index * 16;
    data.set(bytes, offset);
    if (tag === "head") {
      head = offset;
      view.setUint32(offset + 8, 0);
    }
    for (let letter = 0; letter < 4; letter += 1) data[at + letter] = tag.charCodeAt(letter);
    view.setUint32(at + 4, checksum(data.subarray(offset, offset + bytes.length)));
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, bytes.length);
    offset += (bytes.length + 3) & ~3;
  }
  if (head) view.setUint32(head + 8, (0xb1b0afba - checksum(data)) >>> 0);
  return data;
}

function words(values) {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint16(index * 2, value & 0xffff));
  return bytes;
}

const high = value => (value >>> 16) & 0xffff;

// `codes` holds [character code, glyph] pairs.
export function buildCmap(codes) {
  const sorted = [...codes].sort((a, b) => a[0] - b[0]);
  const runs = [];
  for (const [code, glyph] of sorted) {
    const last = runs.at(-1);
    if (last && code === last.to + 1 && glyph === last.glyph + code - last.from && (code & 0xffff)) last.to = code;
    else runs.push({ from: code, to: code, glyph });
  }
  const basic = runs.filter(run => run.to < 0xffff);
  const count = basic.length + 1;
  const tables = [];
  if (count < 8000) {
    const power = Math.floor(Math.log2(count));
    tables.push([3, 1, words([
      4, 16 + count * 8, 0, count * 2, 2 << power, power, count * 2 - (2 << power),
      ...basic.map(run => run.to), 0xffff, 0, ...basic.map(run => run.from), 0xffff,
      ...basic.map(run => run.glyph - run.from), 1, ...Array(count).fill(0),
    ])]);
  }
  if (count >= 8000 || basic.length < runs.length) {
    const size = 16 + runs.length * 12;
    tables.push([3, 10, words([
      12, 0, high(size), size, 0, 0, high(runs.length), runs.length,
      ...runs.flatMap(run => [high(run.from), run.from, high(run.to), run.to, high(run.glyph), run.glyph]),
    ])]);
  }
  const header = [0, tables.length];
  let offset = 4 + tables.length * 8;
  for (const [platform, encoding, bytes] of tables) {
    header.push(platform, encoding, high(offset), offset);
    offset += bytes.length;
  }
  const result = new Uint8Array(offset);
  result.set(words(header));
  offset = 4 + tables.length * 8;
  for (const [, , bytes] of tables) {
    result.set(bytes, offset);
    offset += bytes.length;
  }
  return result;
}

// Writes parts one after the other and puts their offsets, counted from the start, into `head`.
function withOffsets(head, parts) {
  const size = head.length + parts.length;
  let offset = size;
  const offsets = parts.map(part => {
    const at = offset;
    offset += part.length;
    return at * 2;
  });
  return [...head, ...offsets, ...parts.flat()];
}

// `features` maps a tag to [{ glyphs, glyph }]: the glyphs in the text and the one to draw.
// All tables are lists of 16-bit numbers.
export function buildGsub(features) {
  const lookups = [];
  const featureTables = [];
  const tags = [...features.keys()].sort();
  for (const tag of tags) {
    const indexes = [];
    const rules = features.get(tag);
    const sets = new Map();
    for (const rule of rules.filter(({ glyphs }) => glyphs.length > 1)) {
      if (!sets.has(rule.glyphs[0])) sets.set(rule.glyphs[0], []);
      sets.get(rule.glyphs[0]).push(rule);
    }
    if (sets.size) {
      const order = [...sets].sort((a, b) => a[0] - b[0]);
      const coverage = [1, order.length, ...order.map(([glyph]) => glyph)];
      const ligatureSets = order.map(([, list]) => withOffsets([list.length], list
        .sort((a, b) => b.glyphs.length - a.glyphs.length)
        .map(({ glyphs, glyph }) => [glyph, glyphs.length, ...glyphs.slice(1)])));
      const table = withOffsets([1], [coverage, ...ligatureSets]);
      // The number of sets stands between the offset of the coverage and those of the sets.
      table.splice(2, 0, order.length);
      for (let index = 1; index < 3 + order.length; index += 1) if (index !== 2) table[index] += 2;
      indexes.push(lookups.push(withOffsets([4, 0, 1], [table])) - 1);
    }
    const singles = rules.filter(({ glyphs }) => glyphs.length === 1).sort((a, b) => a.glyphs[0] - b.glyphs[0]);
    if (singles.length) {
      const table = [2, 6 + singles.length * 2, singles.length, ...singles.map(({ glyph }) => glyph),
        1, singles.length, ...singles.map(({ glyphs }) => glyphs[0])];
      indexes.push(lookups.push(withOffsets([1, 0, 1], [table])) - 1);
    }
    featureTables.push([0, indexes.length, ...indexes]);
  }
  const tagWords = tag => [(tag.charCodeAt(0) << 8) | tag.charCodeAt(1), (tag.charCodeAt(2) << 8) | tag.charCodeAt(3)];
  const scripts = [1, ...tagWords("DFLT"), 8, 4, 0, 0, 0xffff, tags.length, ...tags.map((_, index) => index)];
  const featureList = [tags.length];
  let offset = 1 + tags.length * 3;
  for (const [index, tag] of tags.entries()) {
    featureList.push(...tagWords(tag), offset * 2);
    offset += featureTables[index].length;
  }
  featureList.push(...featureTables.flat());
  const lookupList = withOffsets([lookups.length], lookups);
  return words(withOffsets([1, 0], [scripts, featureList, lookupList]));
}

// --- Fonts made of drawings ---

function cffNumber(value) {
  if (value >= -107 && value <= 107) return [value + 139];
  if (value >= 108 && value <= 1131) return [247 + ((value - 108) >> 8), (value - 108) & 0xff];
  if (value >= -1131 && value <= -108) return [251 + ((-value - 108) >> 8), (-value - 108) & 0xff];
  return [28, (value >> 8) & 0xff, value & 0xff];
}

const longNumber = value => [29, value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];

function cffIndex(items) {
  if (!items.length) return [0, 0];
  const bytes = [items.length >> 8, items.length & 0xff, 4];
  let offset = 1;
  for (const size of [0, ...items.map(item => item.length)]) {
    offset += size;
    bytes.push(offset >>> 24, (offset >>> 16) & 0xff, (offset >>> 8) & 0xff, offset & 0xff);
  }
  for (const item of items) for (const byte of item) bytes.push(byte);
  return bytes;
}

// Builds an OpenType font from outlines in thousandths of the letter size, y upwards:
// [{ code, width, path }], where the path is a list like ["M", x, y], ["L", x, y] and
// ["C", x1, y1, x2, y2, x, y].
export function buildOutlineFont(glyphs) {
  const clamp = value => Math.max(-32000, Math.min(32000, Math.round(value)));
  let box = [0, 0, 0, 0];
  const programs = [{ width: 500, path: [] }, ...glyphs].map(({ width, path }) => {
    const program = [...cffNumber(clamp(width))];
    let [x, y] = [0, 0];
    for (const [kind, ...points] of path) {
      for (let at = 0; at < points.length; at += 2) {
        const [nextX, nextY] = [clamp(points[at]), clamp(points[at + 1])];
        program.push(...cffNumber(nextX - x), ...cffNumber(nextY - y));
        [x, y] = [nextX, nextY];
        box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
      }
      program.push({ M: 21, L: 5, C: 8 }[kind]);
    }
    return [...program, 14];
  });
  const count = programs.length;
  const start = [1, 0, 4, 4, ...cffIndex([[70]])];
  const topSize = 44;
  const tail = [...cffIndex([]), ...cffIndex([])]; // No strings and no shared programs.
  const charset = start.length + topSize + 11 + tail.length;
  const charStrings = charset + 5;
  const index = cffIndex(programs);
  const secret = [139, 20, 139, 21];
  const top = [
    ...box.flatMap(longNumber), 5, ...longNumber(charset), 15, ...longNumber(charStrings), 17,
    ...longNumber(secret.length), ...longNumber(charStrings + index.length), 18,
  ];
  const cff = Uint8Array.from([...start, ...cffIndex([top]), ...tail, 2, 0, 1, (count - 2) >> 8, (count - 2) & 0xff, ...index, ...secret]);

  const [xMin, yMin, xMax, yMax] = box;
  const widths = [500, ...glyphs.map(({ width }) => clamp(width))];
  const label = [..."Drawn"].map(letter => letter.charCodeAt(0));
  const names = [1, 2, 4, 6];
  const codes = glyphs.map(({ code }) => code);
  return buildSfnt(0x4f54544f, new Map([
    ["CFF ", cff],
    ["OS/2", words([
      4, 500, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, ...Array(14).fill(0), 0x2020, 0x2020, 0x40,
      Math.min(0xffff, ...codes), Math.min(0xffff, Math.max(...codes)), Math.max(yMax, 0), Math.min(yMin, 0), 0, Math.max(yMax, 0), Math.max(-yMin, 0), 0, 0, 0, 0, 450, 700, 0, 32, 1,
    ])],
    ["cmap", buildCmap(codes.map((code, index) => [code, index + 1]))],
    ["head", words([1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 3, 1000, 0, 0, 0, 0, 0, 0, 0, 0, xMin, yMin, xMax, yMax, 0, 8, 2, 0, 0])],
    ["hhea", words([1, 0, Math.max(yMax, 0), Math.min(yMin, 0), 0, Math.max(...widths, 0), xMin, 0, xMax, 1, 0, 0, 0, 0, 0, 0, 0, count])],
    ["hmtx", words(widths.flatMap(width => [Math.max(width, 0), 0]))],
    ["maxp", words([0, 0x5000, count])],
    ["name", words([0, names.length, 6 + names.length * 12, ...names.flatMap(id => [3, 1, 0x409, id, label.length * 2, 0]), ...label])],
    ["post", words([3, 0, 0, 0, 0xff9c, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
  ]));
}

// --- Letters ---

// Bullets and marks of the usual symbol fonts, which have no letters of their own.
const symbolLetters = {
  wingdings: {
    0x6c: "●", 0x6d: "❍", 0x6e: "■", 0x6f: "□", 0x71: "❑", 0x72: "❒", 0x73: "⬧", 0x74: "⧫", 0x75: "◆", 0x76: "❖", 0x77: "⬥",
    0x9e: "·", 0x9f: "•", 0xa0: "▪", 0xa1: "○", 0xa7: "▪", 0xa8: "◻", 0xd8: "➢", 0xdc: "➲", 0xe0: "→", 0xe8: "➔", 0xef: "⇦", 0xf0: "⇨",
    0xfb: "✗", 0xfc: "✓", 0xfd: "☒", 0xfe: "☑", 0x4a: "☺", 0x4c: "☹", 0x28: "☎", 0x2a: "✉", 0x46: "☞",
  },
  symbol: {
    0xb7: "•", 0xae: "→", 0xac: "←", 0xad: "↑", 0xaf: "↓", 0xde: "⇒", 0xdb: "⇔", 0xb3: "≥", 0xa3: "≤", 0xb9: "≠", 0xb1: "±", 0xb4: "×",
    0xb8: "÷", 0xa5: "∞", 0xbb: "≈", 0xb0: "°", 0xd6: "√", 0xe5: "∑", 0xf2: "∫", 0xce: "∈", 0xb6: "∂", 0xa8: "♦", 0xa7: "♣",
    0x61: "α", 0x62: "β", 0x67: "γ", 0x64: "δ", 0x65: "ε", 0x6c: "λ", 0x6d: "μ", 0x70: "π", 0x71: "θ", 0x72: "ρ", 0x73: "σ", 0x77: "ω",
    0x44: "Δ", 0x53: "Σ", 0x57: "Ω",
  },
};

// Zapf Dingbats has its own place in Unicode, except for a few older signs.
const dingbatSigns = {
  0x25: "☎", 0x2a: "☛", 0x2b: "☞", 0x48: "★", 0x6c: "●", 0x6e: "■", 0x73: "▲", 0x74: "▼", 0x75: "◆", 0x77: "◗",
  0xa8: "♣", 0xa9: "♦", 0xaa: "♥", 0xab: "♠", 0xd5: "→", 0xd6: "↔", 0xd7: "↕",
};

function dingbat(code) {
  if (dingbatSigns[code]) return dingbatSigns[code];
  if (code >= 0xac && code <= 0xb5) return String.fromCharCode(0x2460 + code - 0xac);
  return (code > 0x20 && code < 0x7f) || (code > 0xa0 && code < 0xff) ? String.fromCharCode(0x2700 + code - 0x20) : null;
}

const isPrivate = code => (code >= 0xe000 && code <= 0xf8ff) || code >= 0xf0000;
// Marks that change how text runs but are not letters.
const isFormat = code => (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e)
  || (code >= 0x2060 && code <= 0x206f) || code === 0xfeff || (code >= 0xfe00 && code <= 0xfe0f) || code >= 0xe0000;
const isBroken = code => (code < 0x20 && code !== 9 && code !== 10 && code !== 13) || (code >= 0x7f && code < 0xa0)
  || code === 0xfffd || (code & 0xfffe) === 0xfffe || (code >= 0xd800 && code <= 0xdfff) || (code >= 0xfdd0 && code <= 0xfdef);

// The letters a PDF gives for one glyph, cleaned for a book: null when there are none to use.
export function readableText(unicode, fontName = "") {
  let result = "";
  const wingdings = /wingdings$|wingdings-/i.test(fontName);
  const symbols = wingdings ? symbolLetters.wingdings : /^symbol/i.test(fontName) ? symbolLetters.symbol : null;
  for (const character of unicode ?? "") {
    const code = character.codePointAt(0);
    // Plain letters in these fonts are only the numbers of their signs.
    const sign = code >= 0x100 ? null : /dingbats/i.test(fontName) ? dingbat(code) : wingdings ? symbols[code] : null;
    if (sign) result += sign;
    else if (isPrivate(code)) {
      const low = code >= 0xf000 && code <= 0xf0ff ? code & 0xff : 0;
      // Symbol fonts keep their characters at F000; without a table for them, F0B7 is the bullet
      // word processors write and the rest follows ASCII.
      const letter = symbols?.[low] ?? (low === 0xb7 ? "•" : !symbols && low >= 0x20 && low < 0x7f ? String.fromCharCode(low) : null);
      if (letter === null) return null;
      result += letter;
    } else if (isBroken(code)) return null;
    else if (code === 0xad) result += "-"; // Printed, so not a soft hyphen any more.
    else if (code === 9 || code === 10 || code === 13) result += " ";
    else if (!isFormat(code)) result += character;
  }
  // Presentation forms such as "ﬁ" stand for plain letters.
  return result.replace(/[\ufb00-\ufdff\ufe70-\ufefc]/g, letter => letter.normalize("NFKC")).normalize("NFC");
}

const boldName = /bold|black|heavy|demi|semibd|(^|[+-])(sf|ec|la|t\d)?(cm)?(ss)?bx|cmbx|cmb\d|cmssbx|sfb[xi]|medi(ital)?$|-bd|,b|poster/i;
const italicName = /ital|obli|slanted|kursiv|cm(b)?(x)?ti|cmsl|cmmi|sfti|sfsl|sfbi|-it$|[-,](bold)?i$|reguital|mediital/i;
const monoName = /mono|courier|consol|typewriter|cmtt|cmsltt|cmitt|sftt|ectt|lmtt|txtt|menlo|fixed|andale|letter ?gothic|ocr[ab]/i;
const sansName = /sans|arial|helvet|verdana|tahoma|calibri|segoe|roboto|cmss|sfss|lmss|ecss|gothic|futura|univers|frutiger|myriad|inter|lato|nunito|poppins|montserrat|trebuchet|dejavu ?sans|gill|optima|corbel|candara/i;
const serifName = /serif|times|roman|cmr|cmbx|cmti|cmsl|cmcsc|sfrm|sfbx|sfti|sfsl|sfcc|ecrm|lmr|lmb|nimbusrom|georgia|garamond|palat|palladio|caladea|bookman|century|schlbk|cambria|minion|caslon|baskerville|didot|bodoni|charter|utopia|antiqua|libertin|book|liberation ?serif|tinos|merriweather|lora|playfair|constantia/i;

// Usual heights of letters in shares of the letter size, by the names of their glyphs.
function usualHeight(name) {
  const code = /^a(\d+)$/.exec(name)?.[1];
  const letter = code ? String.fromCharCode(Number(code)) : name;
  if (/^[acemnorsuvwxz]$/.test(letter)) return 0.46;
  return /^([A-PR-Z\dbdhkl]|zero|one|two|three|four|five|six|seven|eight|nine)$/.test(letter) ? 0.69 : null;
}

// Type 3 fonts hold small drawings instead of letters. Most are plain outlines and make a real
// font. `outlines` maps the names of the glyphs to { path, width } in the units of the text, or
// to null when a glyph needs colours or pictures. `em` is the letter size in those units: many
// programs write such fonts with a size of 1.
export function drawnFont(source, outlines) {
  const sizes = [];
  let largest = 0;
  for (const [name, outline] of outlines) {
    let [low, top] = [0, 0];
    for (const [, ...points] of outline?.path ?? []) {
      for (let at = 0; at < points.length; at += 2) {
        low = Math.min(low, points[at + 1]);
        top = Math.max(top, points[at + 1]);
        largest = Math.max(largest, Math.abs(points[at]), Math.abs(points[at + 1]));
      }
    }
    const usual = usualHeight(String(name));
    if (usual && top > 0) sizes.push(top / usual);
  }
  sizes.sort((a, b) => a - b);
  let em = sizes[sizes.length >> 1] ?? (largest > 4 || largest < 0.1 ? largest || 1 : 1);
  if (em > 0.75 && em < 1.35) em = 1;
  if (largest / em > 30) em = largest / 30;
  const shapes = new Map();
  const glyphs = [];
  for (const [name, outline] of outlines) {
    if (!outline) continue;
    const code = 0xe000 + glyphs.length;
    shapes.set(name, String.fromCharCode(code));
    glyphs.push({
      code, width: outline.width / em * 1000,
      path: outline.path.map(([kind, ...points]) => [kind, ...points.map(value => value / em * 1000)]),
    });
  }
  const plain = Object.fromEntries(["name", "bold", "black", "italic", "isMonospace", "isSerifFont", "widths"].map(key => [key, source[key]]));
  return { em, shapes, font: { ...plain, data: glyphs.length ? buildOutlineFont(glyphs) : null } };
}

// --- One font of the document ---

export class BookFont {
  #reader = null;
  #glyphs = null;
  #advances = null;
  #codes = new Map(); // "private character|letters" → { text, feature }
  #plain = new Map(); // character code → private character
  #others = new Map(); // letters → private characters beyond the plain one
  #privateCode = 0xe000;

  constructor(id, font) {
    this.id = id;
    this.name = String(font?.name ?? "").replace(/^[A-Z]{6}\+/, "");
    this.missing = !font?.data || Boolean(font.missingFile || font.systemFontInfo);
    this.drawn = false; // Whether any of its letters can be seen.
    this.unreadable = false;
    let style = {};
    if (!this.missing) {
      try {
        this.#reader = new SfntReader(font.data.slice());
        this.missing = this.#reader.isStandIn(this.name);
        this.#glyphs = this.#reader.characters();
        if (!this.missing) style = this.#reader.style();
      } catch {
        this.missing = true;
      }
    }
    const name = this.name;
    this.bold = Boolean(font?.bold || font?.black || style.bold || boldName.test(name));
    this.italic = Boolean(font?.italic || style.italic || italicName.test(name));
    // pdf.js calls a font even when it only holds one or two letters.
    const widths = Object.values(font?.widths ?? {}).filter(width => width > 0);
    this.mono = monoName.test(name) || Boolean(font?.isMonospace && widths.length >= 8 && widths.every(width => Math.abs(width - widths[0]) < 2));
    this.serif = !this.mono && !sansName.test(name) && Boolean(font?.isSerifFont || serifName.test(name) || !font?.name);
    this.composite = Boolean(font?.composite);
    // A font without a letter table: the "letters" are the numbers of its glyphs.
    this.numbered = this.composite && !this.missing
      && Object.keys(font.widths ?? {}).some(code => Number(code) > 0 && Number(code) < 0x20);
  }

  // Whether these glyphs only repeat their numbers as letters.
  checkLetters(glyphs) {
    if (!this.numbered || this.unreadable) return;
    const real = glyphs.filter(glyph => typeof glyph === "object" && glyph);
    if (real.length && real.every(glyph => glyph.unicode?.codePointAt(0) === glyph.originalCharCode)) this.unreadable = true;
  }

  letters(glyph) {
    return this.unreadable ? null : readableText(glyph.unicode, this.name);
  }

  // How a glyph is written in the text of the book: its letters and the stylistic set to use.
  encode(character, letters) {
    const key = `${character}|${letters ?? ""}`;
    let entry = this.#codes.get(key);
    if (entry) return entry;
    if (this.missing) entry = { text: letters ?? "", feature: null };
    else if (!letters) {
      while (this.#plain.has(this.#privateCode)) this.#privateCode += 1;
      this.#plain.set(this.#privateCode, character);
      entry = { text: String.fromCodePoint(this.#privateCode), feature: null };
    } else {
      const code = letters.codePointAt(0);
      const single = String.fromCodePoint(code) === letters;
      if (single && !this.#plain.has(code)) {
        this.#plain.set(code, character);
        entry = { text: letters, feature: null };
      } else if (single && this.#plain.get(code) === character) entry = { text: letters, feature: null };
      else {
        if (!this.#others.has(letters)) this.#others.set(letters, []);
        const shapes = this.#others.get(letters);
        const feature = featureTags[shapes.push(character) - 1];
        // More than a hundred shapes of one letter: show the glyph and give up its text.
        entry = feature ? { text: letters, feature } : this.encode(character, null);
      }
    }
    this.#codes.set(key, entry);
    return entry;
  }

  // The finished font file.
  finish() {
    if (this.missing || !this.drawn) return null;
    const glyphOf = character => this.#glyphs.get(character.codePointAt(0)) ?? 0;
    const codes = new Map();
    for (const [code, character] of this.#plain) {
      const glyph = glyphOf(character);
      if (glyph) codes.set(code, glyph);
    }
    const features = this.#features(codes, glyphOf);
    const tables = new Map([...this.#reader.tables].filter(([tag]) => !/^(GSUB|GPOS|GDEF|kern|kerx|mor[tx]|feat|DSIG|BASE|JSTF)$/.test(tag)));
    tables.set("cmap", buildCmap(codes));
    if (features.size) tables.set("GSUB", buildGsub(features));
    return buildSfnt(this.#reader.view.getUint32(0), tables);
  }

  #features(codes, glyphOf) {
    const rules = [];
    for (const [letters, characters] of this.#others) {
      characters.forEach((character, index) => {
        if (glyphOf(character)) rules.push({ tag: featureTags[index], letters: [...letters].map(letter => letter.codePointAt(0)), glyph: glyphOf(character) });
      });
    }
    // Letters that only occur inside such glyphs have no glyph of their own, but the reader needs
    // one to find the rule. The first letter borrows the joined glyph and the others an empty
    // one, so that the picture is right even where the rules are not followed.
    const blank = codes.get(0x20);
    const taken = new Set(codes.values());
    const free = [];
    for (let glyph = 1; glyph < this.#reader.glyphCount && free.length < 200; glyph += 1) if (!taken.has(glyph)) free.push(glyph);
    const everything = [...free, ...taken];
    for (const { letters, glyph } of rules) {
      letters.forEach((letter, index) => {
        if (codes.has(letter)) return;
        const candidates = [...(index ? [] : [glyph]), ...(blank ? [blank] : []), ...everything];
        codes.set(letter, candidates.find(candidate => {
          codes.set(letter, candidate);
          const seen = new Map();
          return rules.every(rule => {
            if (!rule.letters.every(part => codes.has(part))) return true;
            const key = `${rule.tag} ${rule.letters.map(part => codes.get(part))}`;
            if (seen.has(key) && seen.get(key) !== rule.glyph) return false;
            seen.set(key, rule.glyph);
            return true;
          });
        }) ?? candidates[0]);
      });
    }
    const features = new Map();
    for (const { tag, letters, glyph } of rules) {
      if (!features.has(tag)) features.set(tag, []);
      features.get(tag).push({ glyphs: letters.map(letter => codes.get(letter)), glyph });
    }
    return features;
  }
}
