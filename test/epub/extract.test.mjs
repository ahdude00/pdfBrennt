import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import fontkitModule from "@pdf-lib/fontkit";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractOptions, extractPdf } from "../../src/epub/extract.js";
import { readableText } from "../../src/epub/fonts.js";
import { encodePng, inflate } from "../../src/epub/png.js";
import { makePdf, trueTypeObjects } from "./make-pdf.mjs";

const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIABADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxqvyQ/wBCzR/4U3/1F/8AyW/+zr+nP+I3f9S7/wAq/wD3M/x//t3/AKdfj/wD/9k=", "base64");
const fontkit = fontkitModule.default ?? fontkitModule;
const carlito = readFileSync(new URL("../../src/office-fonts/Carlito-Regular.ttf", import.meta.url));
const font = fontkit.create(carlito);
const pdfjs = new URL("../../node_modules/pdfjs-dist/", import.meta.url).pathname;

async function extract(bytes, { open = {}, ...options } = {}) {
  const task = getDocument({ data: bytes.slice(), cMapUrl: `${pdfjs}cmaps/`, wasmUrl: `${pdfjs}wasm/`, iccUrl: `${pdfjs}iccs/`, verbosity: 0, ...extractOptions, ...open });
  try {
    return await extractPdf(await task.promise, { OPS, ...options });
  } finally {
    await task.destroy();
  }
}

// What an item refers to: its clips, masks, gradients and patterns, and their own in turn.
function definitions(page, item) {
  let found = "";
  for (const [, id] of item.svg.matchAll(/url\(#(\w+)\)/g)) {
    assert.ok(page.defs.has(id), `#${id} is defined on the page`);
    found += page.defs.get(id) + definitions(page, { svg: page.defs.get(id) });
  }
  return found;
}

// Collects the glyphs a page uses, so that only those get widths and letters.
function carlitoFont(name = "f1", { readable = true } = {}) {
  const widths = {};
  const letters = {};
  const add = (glyph, text) => {
    widths[glyph.id] = glyph.advanceWidth * 1000 / font.unitsPerEm;
    letters[glyph.id] = text;
    return glyph.id.toString(16).padStart(4, "0");
  };
  return {
    text: text => `<${[...text].map(letter => add(font.glyphForCodePoint(letter.codePointAt(0)), letter)).join("")}>`,
    joined(text) {
      const { glyphs } = font.layout(text);
      assert.equal(glyphs.length, 1, `${text} is one glyph in this font`);
      return `<${add(glyphs[0], text)}>`;
    },
    glyph: id => `<${add(font.getGlyph(id), "?")}>`,
    objects: () => trueTypeObjects(name, carlito, { widths, letters: readable ? letters : null }),
  };
}

const textsOf = page => page.items.filter(item => item.type === "text");
const near = (value, expected, slack = 0.06) => assert.ok(Math.abs(value - expected) <= slack, `${value} is not about ${expected}`);

async function onePage(content, { objects = {}, resources = "", ...page } = {}, options = {}) {
  return extract(makePdf({ objects, pages: [{ content, resources, ...page }] }), options);
}

async function onePageOfText(write, page = {}) {
  const f = carlitoFont();
  const content = write(f);
  return onePage(content, { ...page, objects: { ...f.objects(), ...page.objects }, resources: `/Font << /F @f1 ${page.fonts ?? ""} >> ${page.resources ?? ""}` });
}

function readPng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = {};
  for (let at = 8; at < bytes.length;) {
    const length = Buffer.from(bytes).readUInt32BE(at);
    chunks[Buffer.from(bytes.subarray(at + 4, at + 8)).toString()] = bytes.subarray(at + 8, at + 8 + length);
    at += length + 12;
  }
  const header = Buffer.from(chunks.IHDR);
  const [width, height, depth, type] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8], header[9]];
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const size = Math.ceil(width * channels * depth / 8);
  const step = Math.max(1, channels * depth >> 3);
  const raw = inflateSync(chunks.IDAT);
  const pixels = [];
  let above = new Uint8Array(size);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (size + 1)];
    const line = raw.subarray(row * (size + 1) + 1, (row + 1) * (size + 1));
    for (let index = 0; index < size; index += 1) {
      const left = index >= step ? line[index - step] : 0;
      const corner = index >= step ? above[index - step] : 0;
      const guess = left + above[index] - corner;
      const [a, b, c] = [left, above[index], corner].map(value => Math.abs(guess - value));
      line[index] += [0, left, above[index], (left + above[index]) >> 1, a <= b && a <= c ? left : b <= c ? above[index] : corner][filter];
    }
    above = line;
    for (let x = 0; x < width; x += 1) {
      const at = x * step;
      const value = depth < 8 ? (line[(x * depth) >> 3] >> (8 - depth - (x * depth & 7))) & ((1 << depth) - 1) : line[at];
      if (type === 3) pixels.push([...chunks.PLTE.subarray(value * 3, value * 3 + 3), chunks.tRNS?.[value] ?? 255].join());
      else if (type === 0) pixels.push([value, value, value].map(part => depth === 1 ? part * 255 : part).concat(255).join());
      else if (type === 2) pixels.push([line[at], line[at + 1], line[at + 2], 255].join());
      else if (type === 4) pixels.push([line[at], line[at], line[at], line[at + 1]].join());
      else pixels.push([...line.subarray(at, at + 4)].join());
    }
  }
  return { width, height, depth, type, pixels };
}

test("spaces that are only gaps become spaces, and wide gaps cut the text", async () => {
  const { pages: [page] } = await onePageOfText(f => `BT /F 10 Tf 20 100 Td [${f.text("Bir")} -280 ${f.text("iki")} 40 ${f.text("de")} -4000 ${f.text("12")}] TJ ET`);
  assert.deepEqual(textsOf(page).map(item => item.text), ["Bir ikide", "12"]);
  const [first, second] = textsOf(page);
  assert.equal(first.chars.length, first.text.length);
  assert.equal(first.chars[0], 0);
  assert.ok(second.box[0] - first.box[2] > 35);
  assert.match(first.svg, />Bir ikide</);
});

test("widely set letters are one word, their wider gaps are spaces", async () => {
  const { pages: [page] } = await onePageOfText(f => `BT /F 10 Tf 3 Tc 20 100 Td ${f.text("GENİŞ YAZI")} Tj 0 Tc 0 -20 Td [${[..."TEZÖNERİSİ"].map((letter, index) => f.text(letter) + (index === 2 ? " -900 " : " -300 ")).join("")}] TJ ET`);
  assert.deepEqual(textsOf(page).map(item => item.text), ["GENİŞ YAZI", "TEZ ÖNERİSİ"]);
});

test("word spacing and horizontal scale move the letters", async () => {
  const { pages: [page] } = await onePageOfText(() => "BT /H 10 Tf 5 Tw 200 Tz 20 100 Td (a b) Tj 100 Tz 0 Tw 0 -20 Td (a b) Tj ET", {
    objects: { helv: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" }, fonts: "/H @helv",
  });
  const [wide, plain] = textsOf(page);
  assert.equal(wide.text, "a b");
  near(plain.box[2] - plain.box[0], 13.9);
  near(wide.box[2] - wide.box[0], 2 * 13.9 + 10);
});

test("letters placed one by one are one text, and an empty soft hyphen separates nothing", async () => {
  const width = letter => font.glyphForCodePoint(letter.codePointAt(0)).advanceWidth * 10 / font.unitsPerEm;
  const { pages: [page] } = await onePageOfText(f => {
    let content = "BT /F 10 Tf 20 100 Td ";
    for (const letter of "karşı") content += `${f.text(letter)} Tj ${width(letter)} 0 Td `;
    // Chrome paints a soft hyphen as a space and goes on at the same place.
    content += `/Span << /ActualText (x) >> BDC ${f.text(" ")} Tj EMC 0 0 Td `;
    for (const letter of "laş ma") content += `${f.text(letter)} Tj ${width(letter)} 0 Td `;
    return `${content} ET`;
  });
  assert.deepEqual(textsOf(page).map(item => item.text), ["karşılaş ma"]);
});

test("a glyph for several letters keeps its letters and its look", async () => {
  const model = await onePageOfText(f => `BT /F 10 Tf 20 100 Td ${f.text("a")} Tj ${f.joined("fi")} Tj ${f.text("ş fi")} Tj ET`);
  const [item] = textsOf(model.pages[0]);
  assert.equal(item.text, "afiş fi");
  assert.equal(item.svg.replace(/<[^>]+>/g, ""), "afiş fi");
  const rebuilt = fontkit.create(Buffer.from(model.fonts.get(item.font).data));
  const joined = font.layout("fi").glyphs[0].id;
  const [, feature] = /font-feature-settings:'(\w+)'/.exec(item.svg);
  assert.deepEqual(rebuilt.layout("fi", { [feature]: true }).glyphs.map(glyph => glyph.id), [joined]);
  assert.deepEqual(rebuilt.layout("fi").glyphs.map(glyph => glyph.id), [..."fi"].map(letter => font.glyphForCodePoint(letter.codePointAt(0)).id));
});

test("letters that only occur inside a joined glyph still find it", async () => {
  const model = await onePageOfText(f => `BT /F 10 Tf 20 100 Td ${f.joined("fi")} Tj ${f.joined("tt")} Tj ET`);
  const [item] = textsOf(model.pages[0]);
  const rebuilt = fontkit.create(Buffer.from(model.fonts.get(item.font).data));
  for (const pair of ["fi", "tt"]) assert.equal(rebuilt.layout(pair, { ss01: true }).glyphs[0].id, font.layout(pair).glyphs[0].id);
});

test("a second shape of a letter is drawn by its own glyph", async () => {
  const other = font.glyphForCodePoint(0x42).id;
  const f = carlitoFont();
  const content = `BT /F 10 Tf 20 100 Td ${f.text("A")} Tj ${f.text("B")} Tj ET`;
  const objects = f.objects();
  objects.f1Map.data = objects.f1Map.data.replace("<0042>", "<0041>");
  const model = await onePage(content, { objects, resources: "/Font << /F @f1 >>" });
  const [item] = textsOf(model.pages[0]);
  assert.equal(item.text, "AA");
  const rebuilt = fontkit.create(Buffer.from(model.fonts.get(item.font).data));
  assert.equal(rebuilt.layout("A", { ss01: true }).glyphs[0].id, other);
});

test("accents painted on their own join the letter below", async () => {
  const { pages: [page] } = await onePageOfText(f => `BT /F 10 Tf 20 100 Td [${f.text("da˘")} 430 ${f.text("g")}] TJ ET`);
  assert.equal(textsOf(page)[0].text, "dağ");
});

test("glyphs without letters are reported, not guessed", async () => {
  const f = carlitoFont("f1", { readable: false });
  const content = `BT /F 10 Tf 20 100 Td ${f.glyph(3)} Tj ${f.text("Gizli metin")} Tj ET`;
  const model = await onePage(content, { objects: f.objects(), resources: "/Font << /F @f1 >>" });
  assert.match(textsOf(model.pages[0])[0].text, /^\ufffd+$/);
  assert.deepEqual(model.warnings.map(({ code, page }) => [code, page]), [["font", 1]]);
  assert.match(textsOf(model.pages[0])[0].svg, /[\ue000-\uf8ff]/);
});

test("letters are cleaned", () => {
  assert.equal(readableText("\ufb01"), "fi");
  assert.equal(readableText("\uf0b7", "Symbol"), "•");
  assert.equal(readableText("\uf0a7", "Wingdings-Regular"), "▪");
  assert.equal(readableText("4", "ZapfDingbats"), "✔");
  assert.equal(readableText("\u00ad"), "-");
  assert.equal(readableText("g\u0306"), "ğ");
  assert.equal(readableText("a\u200b"), "a");
  assert.equal(readableText("\u0003"), null);
  assert.equal(readableText("\ue123"), null);
});

test("raised text keeps its own base line and size", async () => {
  const { pages: [page] } = await onePageOfText(f => `BT /F 12 Tf 20 100 Td ${f.text("x")} Tj /F 7 Tf 5 Ts ${f.text("2")} Tj ET`);
  const [x, two] = textsOf(page);
  assert.deepEqual([x.text, x.base, x.size], ["x", 100, 12]);
  assert.deepEqual([two.text, two.base, two.size], ["2", 95, 7]);
});

test("turned text and a turned, cut page", async () => {
  const { pages: [page] } = await onePageOfText(f => `BT /F 10 Tf 0 1 -1 0 100 40 Tm ${f.text("düz")} Tj 1 0 0 1 30 100 Tm ${f.text("yan")} Tj 1 0 0 1 30 190 Tm ${f.text("dışarıda")} Tj ET`, { more: "/Rotate 90 /CropBox [20 20 180 150]" });
  assert.deepEqual([page.width, page.height], [130, 160]);
  const [level, turned] = textsOf(page);
  assert.equal(textsOf(page).length, 2);
  assert.deepEqual([level.text, level.angle, level.box[0], level.base], ["düz", 0, 20, 80]);
  assert.deepEqual([turned.text, turned.angle], ["yan", 90]);
  assert.match(turned.svg, /transform="matrix\(/);
});

test("text that runs from top to bottom", async () => {
  const objects = {
    v: "<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UTF16-V /DescendantFonts [@cid] >>",
    cid: "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor @info >>",
    info: "<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
  };
  const [item] = textsOf((await onePage("BT /V 10 Tf 100 150 Td <65E5672C> Tj ET", { objects, resources: "/Font << /V @v >>" })).pages[0]);
  assert.deepEqual([item.text, item.angle], ["日本", 90]);
  assert.ok(item.box[3] - item.box[1] >= 20 && item.box[2] - item.box[0] <= 10.1);
});

test("invisible text is kept and stays invisible", async () => {
  const model = await onePageOfText(f => `BT /F 10 Tf 3 Tr 20 100 Td ${f.text("okunan")} Tj ET`);
  const [item] = textsOf(model.pages[0]);
  assert.equal(item.invisible, true);
  assert.match(item.svg, /fill-opacity="0"/);
  assert.equal(model.fonts.get(item.font).data, null, "a font nobody sees is not needed");
});

test("text used as a clip cuts what follows", async () => {
  const { pages: [page] } = await onePageOfText(f => `q BT /F 40 Tf 7 Tr 20 100 Td ${f.text("O")} Tj ET 1 0 0 rg 0 0 200 200 re f Q 0 0 5 5 re f`);
  const [cut, free] = page.items.filter(item => item.type === "path");
  assert.match(definitions(page, cut), /<clipPath [^>]*><text /);
  assert.ok(cut.box[2] < 60);
  assert.doesNotMatch(free.svg, /clip/);
});

test("fonts that are not embedded come without a file but with their style", async () => {
  const names = ["Helvetica-Bold", "Times-Italic", "Courier"];
  const objects = Object.fromEntries(names.map((name, index) => [`s${index}`, `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`]));
  const page = { objects, resources: `/Font << ${names.map((_, index) => `/S${index} @s${index}`).join(" ")} >>` };
  const content = `BT ${names.map((_, index) => `/S${index} 10 Tf 0 20 Td (Metin) Tj`).join(" ")} ET`;
  for (const open of [{}, { standardFontDataUrl: `${pdfjs}standard_fonts/` }]) {
    const { fonts } = await onePage(content, page, { open });
    assert.deepEqual([...fonts.values()].map(({ data, bold, italic, mono, serif }) => [data, bold, italic, mono, serif]),
      [[null, true, false, false, false], [null, false, true, false, true], [null, false, false, true, false]]);
  }
});

const type3 = (matrix, glyphs, widths) => ({
  drawn: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [${matrix}] /CharProcs << ${Object.keys(glyphs).map(name => `/${name} @glyph${name}`).join(" ")} >> /Encoding << /Differences [65 ${Object.keys(glyphs).map(name => `/${name}`).join(" ")}] >> /FirstChar 65 /LastChar ${64 + Object.keys(glyphs).length} /Widths [${widths.join(" ")}] /Resources << >> >>`,
  ...Object.fromEntries(Object.entries(glyphs).map(([name, data]) => [`glyph${name}`, { dict: "", data }])),
});

test("a Type 3 font of plain outlines becomes a real font", async () => {
  const objects = type3("0.001 0 0 0.001 0 0", { A: "700 0 0 0 700 700 d1 0 0 m 350 700 l 700 0 l h f", B: "500 0 0 0 500 700 d1 0 0 m 0 700 500 700 500 0 c h f" }, [700, 500]);
  const model = await onePage("BT 1 0 0 rg /T 20 Tf 20 100 Td (AB) Tj ET", { objects, resources: "/Font << /T @drawn >>" });
  const [item] = textsOf(model.pages[0]);
  assert.deepEqual([item.text, item.size, item.color], ["AB", 20, "#ff0000"]);
  assert.match(item.svg, />AB<\/text>$/);
  assert.doesNotMatch(item.svg, /<path/);
  const built = fontkit.create(Buffer.from(model.fonts.get(item.font).data));
  assert.equal(built.glyphForCodePoint(65).advanceWidth, 700);
  assert.deepEqual(built.glyphForCodePoint(65).path.commands.filter(({ args }) => args.length).map(({ args }) => args), [[0, 0], [350, 700], [700, 0]]);
  assert.equal(built.glyphForCodePoint(66).path.commands[1].command, "bezierCurveTo");
});

test("a Type 3 font written with a size of 1 still says how large its letters are", async () => {
  const objects = type3("1 0 0 1 0 0", { A: "8 0 0 0 7 7 d1 0 0 7 7 re f" }, [8]);
  const [item] = textsOf((await onePage("BT /T 1 Tf 20 100 Td (AA) Tj ET", { objects, resources: "/Font << /T @drawn >>" })).pages[0]);
  near(item.size, 10, 0.5);
  assert.equal(item.text, "AA");
});

test("a coloured Type 3 glyph stays a drawing with its text over it", async () => {
  const objects = type3("0.001 0 0 0.001 0 0", { A: "700 0 d0 1 0 0 rg 0 0 700 700 re f 0 0 1 rg 100 100 300 300 re f" }, [700]);
  const model = await onePage("BT /T 20 Tf 20 100 Td (A) Tj ET", { objects, resources: "/Font << /T @drawn >>" });
  const [item] = textsOf(model.pages[0]);
  assert.match(item.svg, /<path[^>]*#ff0000.*<path[^>]*#0000ff.*<text[^>]*fill-opacity="0"[^>]*>A<\/text>/);
  assert.equal(item.invisible, false);
});

test("lines, clips and form objects", async () => {
  const objects = { form: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 50 50] /Matrix [2 0 0 2 10 10] /Resources << >>", data: "0 1 0 rg 10 10 10 10 re f 40 40 30 30 re f" } };
  const { pages: [page] } = await onePage("q 1 0 0 RG 2 w 1 J 2 j [4 2] 1 d 10 10 m 100 10 l S Q /X Do q 0 0 50 50 re W n 0 0 200 20 re f 100 100 20 20 re f Q q 0 0 m 50 0 l 0 50 l h W n 0 0 200 200 re f Q", { objects, resources: "/XObject << /X @form >>" });
  const [line, inside, cut, half, triangle] = page.items;
  assert.equal(page.items.length, 5, "what is cut away completely is left out");
  assert.match(line.svg, /stroke="#ff0000" stroke-width="2" stroke-linecap="round" stroke-linejoin="bevel" stroke-dasharray="4 2" stroke-dashoffset="1"/);
  assert.deepEqual([line.fill, line.stroke, line.width], [null, "#ff0000", 2]);
  assert.deepEqual(inside.box, [30, 150, 50, 170]);
  assert.doesNotMatch(inside.svg, /clip/, "a clip around the whole drawing says nothing");
  assert.deepEqual(cut.box, [90, 90, 110, 110]);
  assert.deepEqual(half.box, [0, 180, 50, 200]);
  assert.match(definitions(page, triangle), /^<clipPath [^>]*><path d="M0 200H50L0 150Z"\/><\/clipPath>$/);
});

test("transparency, blending and transparent groups", async () => {
  const objects = {
    half: "<< /ca 0.5 /CA 0.25 >>", multiply: "<< /BM /Multiply >>",
    group: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >> /Resources << >>", data: "1 0 0 rg 0 0 50 50 re f 0 0 1 rg 25 25 50 50 re f" },
  };
  const { pages: [page] } = await onePage("q /H gs 10 10 20 20 re B /X Do Q /M gs 0 0 9 9 re f", { objects, resources: "/ExtGState << /H @half /M @multiply >> /XObject << /X @group >>" });
  const [both, red, blue, mixed] = page.items;
  assert.match(both.svg, /fill-opacity="0.5".*stroke-opacity="0.25"/);
  assert.match(red.svg, /^<g opacity="0.5"><path [^>]*><\/g>$/);
  assert.doesNotMatch(red.svg, /fill-opacity/);
  assert.equal(red.group.id, blue.group.id);
  assert.equal(red.svg.slice(red.group.head, -red.group.foot), red.svg.replace(/<\/?g[^>]*>/g, ""));
  assert.match(mixed.svg, /^<g style="mix-blend-mode:multiply">/);
});

test("gradients, patterns, meshes and soft masks", async () => {
  const mesh = [[0, 0, 0, 255, 0, 0], [0, 255, 0, 0, 255, 0], [0, 128, 255, 0, 0, 255]].flat();
  const objects = {
    fn: "<< /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >>",
    axial: "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function @fn /Extend [true true] >>",
    radial: "<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [50 50 0 50 50 40] /Function @fn >>",
    mesh: { dict: "/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 8 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 100 0 100 0 1 0 1 0 1]", data: Buffer.from(mesh) },
    pattern: "<< /PatternType 2 /Shading @axial >>",
    tiles: { dict: "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>", data: "1 0 0 rg 0 0 5 5 re f" },
    gray: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Group << /S /Transparency /CS /DeviceGray >> /Resources << >>", data: "1 g 0 0 100 100 re f" },
    masked: "<< /SMask << /S /Luminosity /G @gray >> >>",
  };
  const resources = "/Shading << /A @axial /R @radial /M @mesh >> /Pattern << /P @pattern /T @tiles >> /ExtGState << /S @masked >>";
  const model = await onePage("q 0 0 50 50 re W n /A sh Q q 0 0 100 100 re W n /R sh Q /M sh /Pattern cs /P scn 0 0 10 10 re f /T scn 0 0 100 100 re f 0 0 8 8 re f q /S gs 0 g 0 0 9 9 re f 20 20 9 9 re f Q", { objects, resources });
  const [axial, radial, meshImage, filled, tiled, single, masked, again] = model.pages[0].items;
  const page = model.pages[0];
  assert.match(axial.svg, /<path [^>]*fill="url\(#\w+\)"/);
  assert.match(definitions(page, axial), /^<linearGradient id="\w+"/);
  assert.match(definitions(page, radial), /<radialGradient .*stop-opacity="0"/);
  assert.equal(meshImage.type, "image");
  const { width, height, pixels } = readPng(model.images.get(meshImage.name).bytes);
  assert.equal(pixels[0], "0,0,0,0");
  const [red, green, blue] = pixels[Math.floor(height * 0.66) * width + (width >> 1)].split(",").map(Number);
  assert.ok(red > 50 && green > 50 && blue > 50, "the colours of the corners meet in the middle");
  assert.match(filled.svg, /fill="url\(#/);
  assert.match(definitions(page, tiled), /<pattern .*fill="#ff0000".*<\/pattern>/);
  assert.deepEqual([single.fill, single.box], ["#ff0000", [0, 195, 5, 200]], "a single tile is drawn directly");
  assert.match(definitions(page, masked), /^<mask .*#ffffff/);
  assert.equal(/mask="[^"]*"/.exec(masked.svg)[0], /mask="[^"]*"/.exec(again.svg)[0], "one mask for both");
});

const picture = (more, data) => ({ dict: `/Type /XObject /Subtype /Image /BitsPerComponent 8 ${more}`, data });

test("a JPEG keeps its bytes when readers show it alike", async () => {
  const exif = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1"), jpeg.subarray(2)]);
  const objects = {
    plain: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode", jpeg),
    turned: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter [/DCTDecode] /Interpolate true", exif),
    changed: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode /Decode [1 0 1 0 1 0]", jpeg),
  };
  const { images, pages: [page] } = await onePage("q 64 0 0 32 10 100 cm /A Do Q q 64 0 0 32 90 100 cm /B Do Q q 64 0 0 32 10 10 cm /C Do Q", { objects, resources: "/XObject << /A @plain /B @turned /C @changed >>" });
  assert.deepEqual(page.items.map(({ name }) => images.get(name).type), ["image/jpeg", "image/jpeg", "image/png"]);
  assert.deepEqual(Buffer.from(images.get(page.items[0].name).bytes), jpeg);
  assert.equal(page.items[1].name, page.items[0].name, "without the camera data both are the same file");
  assert.deepEqual(page.items[0].box, [10, 68, 74, 100]);
});

test("a JPEG that is packed once more is unpacked", async () => {
  let text = "";
  for (let at = 0; at < jpeg.length; at += 4) {
    const part = jpeg.subarray(at, at + 4);
    let value = Buffer.concat([part, Buffer.alloc(4 - part.length)]).readUInt32BE();
    let group = "";
    for (let index = 0; index < 5; index += 1, value = Math.floor(value / 85)) group = String.fromCharCode(33 + value % 85) + group;
    text += part.length === 4 && group === "!!!!!" ? "z" : group.slice(0, part.length + 1);
  }
  const objects = {
    ascii: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter [/ASCII85Decode /DCTDecode]", `${text}~>`),
    flate: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter [ /FlateDecode /DCTDecode ]", deflateSync(jpeg)),
  };
  const { images, pages: [page] } = await onePage("q 64 0 0 32 10 100 cm /A Do Q q 64 0 0 32 90 100 cm /B Do Q", { objects, resources: "/XObject << /A @ascii /B @flate >>" });
  assert.equal(page.items.length, 2);
  for (const { name } of page.items) assert.deepEqual(Buffer.from(images.get(name).bytes), jpeg);
});

test("other pictures become lossless PNG files", async () => {
  const objects = {
    color: picture("/Width 2 /Height 2 /ColorSpace /DeviceRGB /SMask @alpha", Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 8, 7])),
    alpha: picture("/Width 2 /Height 2 /ColorSpace /DeviceGray", Buffer.from([255, 128, 64, 255])),
    bits: { dict: "/Type /XObject /Subtype /Image /Width 4 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 1", data: Buffer.from([0b10100000, 0b01010000]) },
    stencil: { dict: "/Type /XObject /Subtype /Image /Width 4 /Height 2 /ImageMask true /BitsPerComponent 1", data: Buffer.from([0b10100000, 0b01010000]) },
  };
  const content = "q 20 0 0 20 0 0 cm /A Do Q q 20 0 0 20 40 0 cm /B Do Q q 1 0 0 rg 20 0 0 20 80 0 cm /C Do Q q 0 1 0 rg 20 0 0 20 120 0 cm /C Do Q q 20 0 0 20 160 0 cm BI /W 2 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00\x00\x00\xff EI Q";
  const { images, pages: [page] } = await onePage(content, { objects, resources: "/XObject << /A @color /B @bits /C @stencil >>" });
  const read = page.items.map(({ name }) => readPng(images.get(name).bytes));
  assert.deepEqual(read[0].pixels, ["255,0,0,255", "0,255,0,128", "0,0,255,64", "9,8,7,255"]);
  assert.deepEqual([read[1].depth, read[1].pixels.map(pixel => pixel[0] === "2" ? 1 : 0).join("")], [1, "10100101"]);
  assert.deepEqual(read[2].pixels.slice(0, 2), ["255,0,0,0", "255,0,0,255"]);
  assert.deepEqual(read[3].pixels.slice(0, 2), ["0,255,0,0", "0,255,0,255"]);
  assert.deepEqual(read[4].pixels, ["255,0,0,255", "0,0,255,255"]);
});

test("every pixel survives in a PNG", async () => {
  for (const [channels, paint] of [[3, index => [index * 7, index * 13, index * 29]], [4, index => [index, index * 3, index * 5, index * 11]], [3, index => [index, index, index]], [4, index => [index, index, index, 255 - index]], [3, index => [index % 5, 0, 1]]]) {
    const [width, height] = [37, 23];
    const data = Uint8Array.from({ length: width * height * channels }, (_, at) => paint(Math.floor(at / channels))[at % channels] & 0xff);
    const expected = Array.from({ length: width * height }, (_, index) => [...data.subarray(index * channels, (index + 1) * channels), 255].slice(0, 4).join());
    assert.deepEqual(readPng(await encodePng({ width, height, channels, data })).pixels, expected);
  }
});

test("the same picture is stored once", async () => {
  const objects = { a: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode", jpeg), b: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode", jpeg) };
  const page = { content: "q 20 0 0 20 0 0 cm /A Do Q q 20 0 0 20 50 0 cm /B Do Q", resources: "/XObject << /A @a /B @b >>" };
  const { images, pages } = await extract(makePdf({ objects, pages: [page, page, page] }));
  assert.equal(images.size, 1);
  assert.deepEqual(pages.map(({ items }) => items.length), [2, 2, 2]);
});

test("links, contents, title and language", async () => {
  const more = `/Annots [<< /Type /Annot /Subtype /Link /Rect [10 100 60 120] /A << /S /URI /URI (https://ornek.example/a) >> >>
    << /Type /Annot /Subtype /Link /Rect [10 50 60 70] /Dest [@page2 /XYZ 0 150 0] >> << /Type /Annot /Subtype /Link /Rect [10 20 60 40] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>]`;
  const objects = {
    toc: "<< /Type /Outlines /First @one /Last @two /Count 2 >>", one: "<< /Title (Bir) /Parent @toc /Next @two /First @sub /Last @sub /Count 1 >>",
    sub: "<< /Title (Alt) /Parent @one /Dest [@page2 /FitH 120] >>", two: "<< /Title (Iki) /Parent @toc /Prev @one /Dest [@page1 /Fit] >>",
  };
  const model = await extract(makePdf({ objects, pages: [{ content: "", more }, { content: "" }], catalog: "/Outlines @toc /Lang (tr-TR)", info: "/Title (Deneme) /Author (Yazan)" }));
  assert.deepEqual([model.title, model.author, model.language], ["Deneme", "Yazan", "tr"]);
  assert.deepEqual(model.pages[0].links, [
    { box: [10, 80, 60, 100], url: "https://ornek.example/a", page: null, y: null }, { box: [10, 130, 60, 150], url: null, page: 2, y: 50 },
  ]);
  assert.deepEqual(model.outline, [
    { title: "Bir", level: 1, page: 2, y: 80 }, { title: "Alt", level: 2, page: 2, y: 80 }, { title: "Iki", level: 1, page: 1, y: null },
  ]);
});

test("the structure of a tagged PDF points to the items", async () => {
  const f = carlitoFont();
  const content = `BT /F 10 Tf 20 150 Td /H1 << /MCID 0 >> BDC ${f.text("Baş")} Tj EMC 0 -20 Td /P << /MCID 1 >> BDC ${f.text("Metin")} Tj EMC ET /Artifact BMC 0 0 5 5 re f EMC`;
  const objects = {
    ...f.objects(), tree: "<< /Type /StructTreeRoot /K @doc /ParentTree << /Nums [0 [@h @p]] >> >>", doc: "<< /S /Document /P @tree /K [@h @p] >>",
    h: "<< /S /H1 /P @doc /Pg @page1 /K 0 >>", p: "<< /S /Figure /Alt (Resim) /P @doc /Pg @page1 /K 1 >>",
  };
  const { pages: [page] } = await extract(makePdf({ objects, pages: [{ content, resources: "/Font << /F @f1 >>", more: "/StructParents 0" }], catalog: "/StructTreeRoot @tree /MarkInfo << /Marked true >>" }));
  const [head, text, artifact] = page.items;
  assert.equal(artifact.mark, null);
  assert.notEqual(head.mark, text.mark);
  assert.deepEqual(page.structure.children[0], { role: "Document", children: [
    { role: "H1", children: [{ id: head.mark }] }, { role: "Figure", children: [{ id: text.mark }], alt: "Resim" },
  ] });
});

test("hidden layers are left out", async () => {
  const objects = { on: "<< /Type /OCG /Name (Acik) >>", off: "<< /Type /OCG /Name (Kapali) >>" };
  const { pages: [page] } = await extract(makePdf({ objects, catalog: "/OCProperties << /OCGs [@on @off] /D << /OFF [@off] >> >>", pages: [{ resources: "/Properties << /A @on /B @off >>", content: "/OC /A BDC 0 0 10 10 re f EMC /OC /B BDC 50 50 10 10 re f EMC" }] }));
  assert.deepEqual(page.items.map(({ box }) => box), [[0, 190, 10, 200]]);
});

test("progress is told, and a stop is obeyed", async () => {
  const bytes = makePdf({ pages: [{ content: "" }, { content: "" }] });
  const seen = [];
  await extract(bytes, { progress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(seen, [[1, 2], [2, 2]]);
  const controller = new AbortController();
  await assert.rejects(extract(bytes, { signal: controller.signal, progress: () => controller.abort() }), { name: "AbortError" });
});

test("the model can be sent to the worker", async () => {
  const model = await onePageOfText(f => `BT /F 10 Tf 20 100 Td ${f.text("Selam")} Tj ET`);
  assert.deepEqual(structuredClone(model), model);
});

test("a damaged page is reported and does not cost the others", async () => {
  const objects = { broken: "5" };
  const bytes = makePdf({ objects, pages: [{ content: "0 0 10 10 re f" }, { content: "0 0 10 10 re f" }] });
  const damaged = Buffer.from(bytes);
  const at = damaged.indexOf("/Kids [");
  const kids = damaged.toString("latin1", at, damaged.indexOf("]", at) + 1);
  damaged.write(kids.replace(/(\d+)( 0 R\])$/, (_, number, rest) => "1".padStart(number.length) + rest), at, "latin1");
  const model = await extract(new Uint8Array(damaged));
  assert.equal(model.pages.length, 2);
  assert.equal(model.pages[0].items.length, 1);
  assert.deepEqual([model.pages[1].items, model.warnings.map(({ code, page }) => [code, page])], [[], [["page", 2]]]);
});

test("a mask or clip is written once, however many pieces it cuts", async () => {
  const marks = Array.from({ length: 300 }, (_, index) => `${(index * 7) % 190} ${(index * 13) % 190} 3 3 re f`).join("\n");
  const wave = Array.from({ length: 600 }, (_, index) => `${(100 + 90 * Math.cos(index / 95)).toFixed(2)} ${(100 + 90 * Math.sin(index / 95)).toFixed(2)} ${index ? "l" : "m"}`).join("\n");
  const objects = {
    masked: "<< /SMask << /S /Luminosity /G @shape >> >>",
    shape: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Group << /S /Transparency /CS /DeviceGray >> /Resources << >>", data: `1 g\n${marks}` },
    tiles: { dict: "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << >>", data: marks },
  };
  const resources = "/ExtGState << /M @masked >> /Pattern << /T @tiles >>";
  const spread = Array.from({ length: 300 }, (_, index) => `/Pattern cs /T scn ${index % 9} 0 180 180 re f`).join("\n");
  for (const content of [`/M gs 1 0 0 rg\n${marks}`, `${wave} h W n 1 0 0 rg\n${marks}`, spread]) {
    const { pages: [page] } = await onePage(content, { objects, resources });
    assert.ok(page.items.length > 250);
    const size = page.items.reduce((sum, { svg }) => sum + svg.length, 0) + [...page.defs.values()].join("").length;
    assert.ok(size < 150_000, `${size} characters for ${content.length}`);
  }
});

test("a PDF that grows too large stops with a sentence, not with a crash", async () => {
  const bytes = makePdf({ pages: [{ content: Array.from({ length: 100 }, (_, index) => `${index} 0 5 5 re f`).join("\n") }] });
  await assert.rejects(extract(bytes, { limit: 2000 }), error => /çok büyük/.test(error.message) && /out of memory/i.test(error.name));
  assert.equal((await extract(bytes, { limit: 20_000 })).pages[0].items.length, 100);
});

async function formPage(fields) {
  const names = Object.keys(fields);
  const objects = {
    ...Object.fromEntries(names.map(name => [name, `<< /Type /Annot /Subtype /Widget /T (${name}) /F 4 /DA (/Helv 0 Tf 0 0 1 rg) /P @page1 ${fields[name]} >>`])),
    acro: `<< /Fields [${names.map(name => `@${name}`).join(" ")}] /DR << /Font << /Helv @helv >> >> /DA (/Helv 0 Tf 0 g) >>`,
    helv: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    apDrawn: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 100 20] /Resources << /Font << /Helv @helv >> >>", data: "/Tx BMC BT /Helv 12 Tf 2 5 Td (Kendi cizimi) Tj ET EMC" },
    apEmpty: { dict: "/Type /XObject /Subtype /Form /BBox [0 0 100 20] /Resources << >>", data: "1 1 1 rg 0 0 100 20 re f" },
  };
  const model = await extract(makePdf({ objects, catalog: "/AcroForm @acro", pages: [{ content: "", more: `/Annots [${names.map(name => `@${name}`).join(" ")}]` }] }));
  return { model, texts: textsOf(model.pages[0]).map(({ text }) => text), warnings: model.warnings.map(({ code, page }) => [code, page]) };
}

test("form values without a drawing of their own are shown", async () => {
  const { model, texts, warnings } = await formPage({
    name: "/FT /Tx /V (Ayse Yilmaz) /Rect [20 160 120 180]", empty: "/FT /Tx /V (Bos cizim) /AP << /N @apEmpty >> /Rect [20 130 120 150]",
    drawn: "/FT /Tx /V (Kendi cizimi) /AP << /N @apDrawn >> /Rect [20 100 120 120]", blank: "/FT /Tx /Rect [20 90 120 99]",
    choice: "/FT /Ch /Ff 131072 /Opt [[(06) (Ankara)] [(34) (Istanbul)]] /V (34) /Rect [20 70 120 88]",
    checked: "/FT /Btn /V /Yes /AS /Yes /Rect [130 70 145 85]", open: "/FT /Btn /V /Off /AS /Off /Rect [150 70 165 85]",
    long: "/FT /Tx /Ff 4096 /V (Bir iki uc dort bes alti yedi sekiz dokuz on) /Rect [20 10 80 66]", hidden: "/FT /Tx /F 2 /V (Gizli) /Rect [90 10 160 20]",
  });
  assert.deepEqual(texts.slice(0, 5).sort(), ["Ayse Yilmaz", "Bos cizim", "Istanbul", "Kendi cizimi", "✓"]);
  assert.ok(texts.length > 6, "long text is broken into lines");
  assert.equal(texts.slice(5).join(" "), "Bir iki uc dort bes alti yedi sekiz dokuz on");
  assert.deepEqual(warnings, []);
  const item = textsOf(model.pages[0]).find(({ text }) => text === "Ayse Yilmaz");
  assert.ok(item.box[0] >= 20 && item.box[1] >= 20 && item.box[2] <= 120 && item.box[3] <= 40);
  assert.equal(item.color, "#0000ff");
  assert.ok(model.fonts.has(item.font));
});

test("passwords stay secret, and what cannot be shown is reported", async () => {
  const { model, texts, warnings } = await formPage({ secret: "/FT /Tx /Ff 8192 /V (parolam) /Rect [20 160 120 180]" });
  assert.deepEqual(texts, []);
  assert.deepEqual(warnings, [["form", 1]]);
  assert.doesNotMatch(JSON.stringify([model.pages, model.warnings]), /parolam/);
});

test("a JPEG is not cut when the PDF gives a wrong length", async () => {
  const objects = { short: picture("/Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode", jpeg) };
  const text = Buffer.from(makePdf({ objects, pages: [{ content: "q 64 0 0 32 10 100 cm /A Do Q", resources: "/XObject << /A @short >>" }] })).toString("latin1");
  for (const length of ["300", "999"]) {
    const { images } = await extract(new Uint8Array(Buffer.from(text.replace(`/Length ${jpeg.length}`, `/Length ${length}`), "latin1")));
    const [image] = images.values();
    assert.equal(image.type, "image/png");
    assert.match(readPng(image.bytes).pixels.at(-1), /^\d+,1\d\d,/, "the last corner is still green");
  }
});

test("a picture is never taken from a PDF that is attached", async () => {
  const other = Buffer.from(jpeg);
  other[other.length - 4] ^= 0x10;
  const dict = `/Type /XObject /Subtype /Image /BitsPerComponent 8 /Width 16 /Height 8 /ColorSpace /DeviceRGB /Filter /DCTDecode`;
  const inner = header => Buffer.concat([Buffer.from(`${header}1 0 obj\n<< ${dict} /Length ${other.length} >>\nstream\n`, "latin1"), other, Buffer.from("\nendstream\nendobj\n", "latin1")]);
  for (const header of ["%PDF-1.4\n", "\n"]) {
    const objects = { image: { dict, data: jpeg }, attached: { dict: "/Type /EmbeddedFile", data: inner(header) } };
    const { images } = await onePage("q 64 0 0 32 10 100 cm /A Do Q", { objects, resources: "/XObject << /A @image >>" });
    assert.notDeepEqual(Buffer.from([...images.values()][0].bytes), other);
  }
});

test("unpacking stops at a limit", () => {
  const packed = deflateSync(Buffer.alloc(5_000_000));
  assert.equal(inflate(packed, 6_000_000).length, 5_000_000);
  assert.throws(() => inflate(packed, 1_000_000), /too large/);
});
