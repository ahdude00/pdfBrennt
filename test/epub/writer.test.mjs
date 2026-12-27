// Writes books from hand-made models and checks the files the way a strict reading system would:
// every part is parsed, every id must be unique and every link must lead somewhere.
import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { guessLanguage, readableColor, writeFlowEpub } from "../../src/epub/flow.js";
import { packageEpub } from "../../src/epub/package.js";
import { previewFixed, previewFlow } from "../../src/epub/preview.js";
import { cleanSvg, escapeXml, safeUrl } from "../../src/epub/xml.js";
import { parseXml } from "../../src/udf/xml.js";

const now = "2026-01-02T03:04:05Z";
const id = "11111111-2222-4333-8444-555555555555";
const pixel = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), letter => letter.charCodeAt(0));

const run = (text, style) => ({ text, ...style });
const paragraph = (...runs) => ({ type: "paragraph", runs: runs.map(item => typeof item === "string" ? run(item) : item), page: 1 });
const heading = (level, text, key) => ({ type: "heading", level, runs: [run(text)], page: 1, id: key });
const note = (key, marker, ...runs) => ({ ...paragraph(...runs), type: "note", id: key, marker });
const cell = (text, more) => ({ runs: [run(text)], header: false, colSpan: 1, rowSpan: 1, ...more });
const sentence = "Bu kitap bir deneme için yazıldı ve çok kısa olan cümleleri daha uzun göstermek üzere yineler. ";
const long = sentence.repeat(20);

const makeModel = more => ({
  title: "Deneme", author: "Yazar", language: null, outline: [], pages: [], warnings: [],
  fonts: new Map([
    ["g_d0_f1", { name: "Used", data: Uint8Array.of(0, 1, 0, 0, 1, 2, 3, 4) }],
    ["g_d0_f2", { name: "Never", data: Uint8Array.of(0x4f, 0x54, 0x54, 0x4f, 9) }],
    ["bare", { name: "Without data", data: null, bold: true, serif: false }],
  ]),
  images: new Map([["img1.png", { width: 40, height: 30, type: "image/png", bytes: pixel }], ["never.png", { width: 1, height: 1, type: "image/png", bytes: pixel }]]),
  ...more,
});
const makeBook = (blocks, more) => ({ title: "Deneme", author: "", language: null, blocks, report: {}, ...more });
const drawing = (svg, more) => ({ type: "drawing", box: [10, 10, 110, 60], svg: [svg].flat(), fonts: [], images: [], share: 0.5, alt: "", page: 4, ...more });

function parse(source) {
  assert.doesNotMatch(source, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/u);
  assert.ok(source.isWellFormed());
  return parseXml(source.replace("<!DOCTYPE html>\n", ""), message => { throw new Error(message ?? "Invalid XML."); });
}

function* walk(element) {
  yield element;
  for (const child of element.children) yield* walk(child);
}

function open(bytes) {
  const parts = unzipSync(bytes);
  const text = path => strFromU8(parts[path]);
  assert.equal(parse(text("META-INF/container.xml")).children[0].children[0].attributes["full-path"], "EPUB/package.opf");
  const opf = parse(text("EPUB/package.opf"));
  const items = [...walk(opf)].filter(({ name }) => name === "item").map(({ attributes }) => attributes);
  const byId = new Map(items.map(item => [item.id, item]));
  assert.equal(byId.size, items.length);
  assert.deepEqual(items.map(({ href }) => `EPUB/${href}`).sort(), Object.keys(parts).filter(path => /^EPUB\/(?!package\.opf)/u.test(path)).sort());

  const pages = new Map();
  for (const item of items.filter(item => item["media-type"] === "application/xhtml+xml")) {
    const root = parse(text(`EPUB/${item.href}`));
    const elements = [...walk(root)];
    const ids = elements.flatMap(({ attributes }) => attributes.id ? [attributes.id] : []);
    assert.equal(new Set(ids).size, ids.length, `Repeated id in ${item.href}`);
    assert.equal(/\bsvg\b/u.test(item.properties ?? ""), elements.some(({ name }) => name === "svg"));
    assert.ok(elements.find(({ name }) => name === "title").text.trim());
    pages.set(item.href, { root, elements, ids: new Set(ids), source: text(`EPUB/${item.href}`) });
  }
  const resolves = (value, from) => {
    const [path, fragment] = value.split("#");
    const target = path || from;
    assert.ok(items.some(({ href }) => href === target), `${value} in ${from}`);
    if (fragment !== undefined) assert.ok(pages.get(target).ids.has(fragment), `${value} in ${from}`);
  };
  for (const [href, { elements, ids }] of pages) for (const { name, attributes } of elements) {
    assert.ok(!["script", "iframe", "object", "foreignObject"].includes(name));
    for (const [key, value] of Object.entries(attributes)) {
      assert.doesNotMatch(key, /^on/iu);
      if (!["href", "src", "xlink:href"].includes(key)) {
        for (const [, target] of value.matchAll(/url\(#([^)]*)\)/gu)) assert.ok(ids.has(target));
        continue;
      }
      if (name === "a" && /^(https?:|mailto:)/u.test(value)) continue;
      resolves(value, href);
    }
  }
  const ncx = [...walk(parse(text("EPUB/toc.ncx")))];
  for (const { name, attributes } of ncx) if (name === "content") resolves(attributes.src, "nav.xhtml");
  const order = [...walk(opf)].filter(({ name }) => name === "itemref").map(({ attributes }) => byId.get(attributes.idref).href);
  assert.equal(new Set(order).size, order.length);
  return { parts, opf: text("EPUB/package.opf"), css: text("EPUB/style.css"), nav: pages.get("nav.xhtml"), ncx, order, pages,
    html: order.map(href => pages.get(href).source.match(/<body>\n([\s\S]*)\n<\/body>/u)[1]).join("\n") };
}

const write = (blocks, { model, ...more } = {}) => open(writeFlowEpub(makeModel(model), makeBook(blocks, more), { now, id }));

test("package: mimetype comes first and uncompressed, the same input gives the same bytes", () => {
  const input = { title: "Bir", language: "tr", documents: [{ name: "a.xhtml", title: "A", body: "<p>Metin</p>" }], now };
  const bytes = packageEpub(input);
  assert.equal(strFromU8(bytes.subarray(30, 58)), "mimetypeapplication/epub+zip");
  assert.deepEqual([bytes[8], bytes[9], bytes[28], bytes[29]], [0, 0, 0, 0]);
  assert.deepEqual(packageEpub(input), bytes);
  const { opf } = open(bytes);
  assert.match(opf, /<meta property="dcterms:modified">2026-01-02T03:04:05Z<\/meta>/u);
  // Without an identifier the content names the book.
  const identifier = source => source.match(/urn:uuid:[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}/u)[0];
  assert.notEqual(identifier(opf), identifier(open(packageEpub({ ...input, documents: [{ name: "a.xhtml", title: "A", body: "<p>Metın</p>" }] })).opf));
  assert.match(open(packageEpub({ ...input, id })).opf, new RegExp(`>urn:uuid:${id}<`, "u"));
});

test("package: fixed layout, nested contents and unsafe names", () => {
  const viewport = { width: 595.28, height: 841.89 };
  const documents = [1, 2, 3].map(number => ({ name: `page-${number}.xhtml`, title: `Sayfa ${number}`, body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842"><text>${number}</text></svg>`, viewport }));
  const toc = [["Bir", 2, 1], ["Derin", 5, 1], ["Orta", 3, 2], ["Son", 1, 3]].map(([title, level, page]) => ({ title, level, href: `page-${page}.xhtml` }));
  const book = open(packageEpub({ title: "Sabit", language: "tr", layout: "fixed", documents, toc, now, id }));
  assert.match(book.opf, /rendition:layout">pre-paginated/u);
  assert.match(book.opf, /rendition:spread">auto/u);
  assert.match(book.pages.get("page-1.xhtml").source, /<meta name="viewport" content="width=595, height=842"\/>/u);
  const tree = list => list.children.map(item => [item.children[0].text, ...item.children.slice(1).map(tree)]);
  assert.deepEqual(tree(book.nav.elements.find(({ name }) => name === "ol")), [["Bir", [["Derin"], ["Orta"]]], ["Son"]]);
  assert.equal(book.ncx.filter(({ name }) => name === "navPoint").length, 4);
  assert.match(open(packageEpub({ title: "Slayt", layout: "fixed", documents: [{ ...documents[0], viewport: { width: 960, height: 540 } }], now })).opf, /rendition:spread">none/u);
  for (const name of ["../a.xhtml", "/a.xhtml", "a b.xhtml", "nav.xhtml", "", "a//b.xhtml", ".x"]) {
    assert.throws(() => packageEpub({ title: "", documents: [{ name, title: "", body: "<p/>" }] }), /file name/u);
  }
  assert.throws(() => packageEpub({ title: "", documents: [documents[0], { ...documents[0], name: "Page-1.xhtml" }] }), /file name/u);
});

test("flow: struck-out and underlined words keep their lines", () => {
  const book = write([
    heading(1, "Madde ", "a"),
    paragraph("Kira ", run("1.000", { strike: true }), " ", run("2.000", { underline: true }), " TL. ", run("site", { href: "https://example.org/", underline: true })),
  ]);
  assert.match(book.html, /Kira <s>1\.000<\/s> <u>2\.000<\/u> TL\. <a href="https:\/\/example\.org\/">site<\/a>/);
});

test("flow: a list item can hold a second paragraph", () => {
  const items = [{ runs: [run("Birinci. "), run("\n"), run(" Devamı.")] }, { runs: [run("İkinci"), run("\n")] }];
  const book = write([heading(1, "Bir", "a"), { type: "list", ordered: true, page: 1, items }]);
  assert.match(book.html, /<li>Birinci\. ?<br\/>Devamı\.<\/li>\s*<li>İkinci<\/li>/u);
});

test("flow: every kind of block", () => {
  const book = write([
    paragraph("Kapak"),
    heading(1, "Bir", "h1"),
    paragraph("Metin ", run("kalın", { bold: true }), " ", run("eğik", { italic: true }), run("2", { sup: true }), run("n", { sub: true }), run("kod", { mono: true })),
    { ...paragraph("Orta"), align: "center" }, { ...paragraph("Sağ"), align: "right" },
    { type: "list", ordered: true, start: 4, numbering: "a", page: 1, items: [{ runs: [run("dört")] }, { runs: [run("beş")], children: { ordered: false, items: [{ runs: [run("iç")] }] } }] },
    { type: "code", lines: ["if (a < b) {", "", "  c & d", "}"], page: 1 },
    { type: "table", caption: [run("Tablo 1")], page: 2, rows: [
      [cell("Ad", { header: true }), cell("Sayı", { header: true, colSpan: 2 })],
      [cell("Elma", { rowSpan: 2, header: true }), cell("1"), cell("2")], [cell("3"), cell("4")]] },
    { type: "image", name: "img1.png", share: 0.25, alt: "Nokta", caption: [run("Şekil 1")], page: 3 },
    drawing(['<path d="M10 10L20 20" stroke="#000000" fill="none"/>', '<text class="f-g_d0_f1" x="1 2" y="3">Çizim &amp; metin</text>', '<text class="f-bare">x</text>', '<image href="images/img1.png" width="1" height="1"/>'], { caption: [run("Şekil 2")] }),
    { type: "break", page: 5 },
    paragraph("Son"),
  ]);
  const { html } = book;
  assert.match(html, /<p>Metin <b>kalın<\/b> <i>eğik<\/i><sup>2<\/sup><sub>n<\/sub><code>kod<\/code><\/p>/u);
  assert.match(html, /<p class="center">Orta<\/p>\n<p class="right">Sağ<\/p>/u);
  assert.match(html, /<ol type="a" start="4">\n<li>dört<\/li>\n<li>beş<ul>\n<li>iç<\/li>\n<\/ul><\/li>\n<\/ol>/u);
  assert.match(html, /<pre><code><span>if \(a &lt; b\) \{\n<\/span><span>\n<\/span><span> {2}c &amp; d\n<\/span>/u);
  assert.match(html, /<caption>Tablo 1<\/caption>\n<thead>\n<tr><th scope="col">Ad<\/th><th scope="colgroup" colspan="2">Sayı<\/th><\/tr>\n<\/thead>/u);
  assert.match(html, /<th scope="rowgroup" rowspan="2">Elma<\/th><td>1<\/td>/u);
  assert.match(html, /<img src="images\/image-1.png" alt="Nokta" width="40" height="30" style="width:25%;[^"]*"\/>\n<figcaption>Şekil 1<\/figcaption>/u);
  assert.match(html, /<svg [^>]*viewBox="9 9 102 52"[^>]*role="img" aria-label="Çizim &amp; metin x" style="width:50%;/u);
  assert.match(html, /<text class="f1" x="1 2" y="3">Çizim &amp; metin<\/text>/u);
  assert.match(html, /<hr\/>/u);
  // Only what is used is in the file, and one picture is there once.
  assert.deepEqual(Object.keys(book.parts).filter(path => /images|fonts/u.test(path)), ["EPUB/images/image-1.png", "EPUB/fonts/f1.ttf"]);
  assert.match(book.css, /@font-face\{font-family:"f1";src:url\(fonts\/f1\.ttf\)\}/u);
  assert.match(book.css, /\.f2\{font-family:sans-serif;font-weight:bold\}/u);
  // The page before the first heading is in the contents.
  assert.deepEqual(book.nav.elements.filter(({ name }) => name === "a").map(({ text }) => text), ["Deneme", "Bir"]);
  assert.match(book.opf, /<dc:creator>Yazar<\/dc:creator>/u);
});

test("flow: equal runs join and spaces stay single", () => {
  const { html } = write([
    paragraph(run(" iki ", { bold: true }), run(" "), run("kelime", { bold: true }), run("  sonra"), run("\nsatır "), run("eğik ", { italic: true }), run(" düz\u00a0x  ")),
    paragraph(run("ye", { italic: true }), run("ni", { italic: true }), run("den")),
    paragraph(run("   ")),
    paragraph("Giriş ", run(" . . . . . . . . . . . . . . . . . . . . . . . . . . ."), " 12"),
  ]);
  assert.equal(html, "<p><b>iki kelime</b> sonra satır <i>eğik</i> düz\u00a0x</p>\n<p><i>yeni</i>den</p>\n<p>Giriş .......... 12</p>");
});

test("flow: a colour keeps its hue where it is readable by day and by night", () => {
  const { html } = write([paragraph(run(long, { color: "#222233" }), run("kırmızı", { color: "#ff0000" }), run("gri", { color: "#777777" }), run("sahte", { color: 'red" onclick="x' }))]);
  assert.match(html, /<span style="color:#[\da-f]{6}">kırmızı<\/span>grisahte<\/p>/u);
  assert.equal(html.match(/style=/gu).length, 1);
  for (const color of ["#ff0000", "#ffff00", "#0000ff", "#003300", "#ffcc99"]) {
    const [red, green, blue] = readableColor(color).match(/[\da-f]{2}/gu).map(value => (parseInt(value, 16) / 255 + 0.055) / 1.055).map(value => value ** 2.4);
    const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    assert.ok(1.05 / (light + 0.05) > 4.4 && (light + 0.05) / 0.05 > 4.4, `${color} ${light}`);
  }
});

test("flow: notes and links lead both ways, across documents too", () => {
  const book = write([
    heading(1, "Bir", "a"), paragraph(long, run("1", { sup: true, note: "n1" }), " ve ", run("ikinci bölüm", { target: "b" })),
    note("n1", "1", "Birinci not ", run("2", { sup: true, note: "n2" })), note("n2", "2", "Notun notu"),
    heading(1, "İki", "b"), paragraph(long, run("1", { sup: true, note: "n1" }), run("site", { href: "https://example.org/x" }), run("boş", { target: "yok" }), run("boş", { note: "yok" })),
    note("alone", "*", "Kimse anmıyor"),
  ]);
  assert.deepEqual(book.order, ["part-001.xhtml", "part-002.xhtml"]);
  const [first, second] = book.order.map(href => book.pages.get(href));
  const references = page => page.elements.filter(({ attributes }) => attributes["epub:type"] === "noteref");
  assert.deepEqual(references(first).map(({ attributes }) => attributes.href), ["#note-1", "#note-2"]);
  assert.deepEqual(references(second).map(({ attributes }) => attributes.href), ["part-001.xhtml#note-1"]);
  const asides = first.elements.filter(({ name }) => name === "aside");
  assert.deepEqual(asides.map(({ attributes }) => [attributes.id, attributes["epub:type"]]), [["note-1", "footnote"], ["note-2", "footnote"]]);
  // The link back leads to the place that refers to the note.
  for (const [index, aside] of asides.entries()) {
    const back = [...walk(aside)].find(({ attributes }) => attributes.role === "doc-backlink");
    assert.equal(back.attributes.href, `#${references(first)[index].attributes.id}`);
  }
  assert.match(first.source, /<a href="part-002.xhtml#heading-2">ikinci bölüm<\/a>/u);
  assert.match(second.source, /<a href="https:\/\/example.org\/x">site<\/a>boşboş<\/p>\n<p class="note">\* Kimse anmıyor<\/p>/u);
});

test("flow: long chapters are cut at headings, short sections stay together", () => {
  const section = Array.from({ length: 30 }, () => paragraph(long));
  const chapters = write([heading(1, "Kitap"), ...["A", "B", "C"].flatMap(name => [heading(2, name), ...section, heading(3, `${name} altı`), ...section, heading(3, `${name} sonu`), ...section])]);
  assert.ok(chapters.order.length > 3);
  for (const href of chapters.order) {
    const { root, source } = chapters.pages.get(href);
    assert.ok(source.length < 260_000);
    assert.match(root.children[1].children[0].name, /^h[123]$/u);
    assert.equal(root.children[1].children.at(-1).name, "p");
  }
  assert.equal(write([1, 2, 3, 4].flatMap(number => [heading(1, `Madde ${number}`), paragraph(sentence)])).order.length, 1);

  // One very long table, list or listing is cut as well, and nothing of it is lost.
  const rows = [[cell("Ad", { header: true }), cell("Değer", { header: true })], ...Array.from({ length: 6000 }, (_, index) => index % 3 ? [cell(`s${index}`)] : [cell(`u${index}`, { rowSpan: 3 }), cell(`s${index}`)])];
  const huge = write([
    { type: "table", rows, page: 1 },
    { type: "list", ordered: true, items: Array.from({ length: 6000 }, (_, index) => ({ runs: [run(`Madde metni ${index} ve biraz daha`)] })), page: 1 },
    { type: "code", lines: Array.from({ length: 9000 }, (_, index) => `satır ${index} ve devamı`), page: 1 },
  ]);
  assert.ok(huge.order.length > 4);
  for (const page of huge.pages.values()) assert.ok(page.source.length < 260_000);
  assert.equal(huge.html.match(/<td[^>]*>s\d+<\/td>/gu).length, 6000);
  assert.ok(huge.html.match(/<thead>/gu).length > 1);
  assert.equal(huge.html.match(/<li>/gu).length, 6000);
  const lists = [...huge.html.matchAll(/<ol start="(\d+)">\n<li>Madde metni (\d+) /gu)];
  assert.ok(lists.length > 0 && lists.every(([, start, index]) => Number(start) === Number(index) + 1));
  assert.equal(huge.html.match(/<span>satır/gu).length, 9000);
});

test("flow: a wide table turns into cards on a phone", () => {
  const names = ["Şehir", "Nüfus", "Yüzölçümü", "Yükseklik", "Kuruluş", "Telefon"];
  const { html, css } = write([{ type: "table", page: 1, rows: [names.map(name => cell(name, { header: true })), names.map(() => cell("Kahramanmaraş"))] }]);
  assert.match(html, /<table class="cards( dense)?">/u);
  assert.match(html, /<td data-label="Yüzölçümü">Kahramanmaraş<\/td>/u);
  assert.match(css, /@media \(max-width:36em\)/u);
});

test("flow: hostile and odd input still gives a valid book", () => {
  const evil = '<script>alert(1)</script> " \' & ]]> \u0000\u0008\u000b\u001f\u0085\ufffe\ufdd0 \ud800 \udc00 \u{1f600} \u202eters\u202c &#0; &lt;';
  const evilFont = "x} body{display:none} a{";
  const book = write([
    heading(9, evil, evil), heading(0, "", "empty"), heading(NaN, "\u0000 ", "blank"),
    paragraph(run(evil, { href: "javascript:alert(1)" }), run("a", { href: "JaVaScRiPt:alert(1)" }), run("b", { href: "data:text/html,x" }), run("c", { href: "file:///etc/passwd" }),
      run("d", { href: 'https://example.org/"><script>|[]{}^`\\ ş%zz#a#b' }), run("e", { href: "mailto:a@b.org?subject=x y" }), run("f", { target: evil }), run("g", { target: "empty" }), run("h", { note: evil })),
    note(evil, evil, evil),
    { type: "code", lines: [evil, "a\nb"], page: 1 },
    { type: "list", ordered: true, start: 1.5, items: [], page: 1 }, { type: "list", ordered: false, items: [{ runs: [run(evil)] }, { runs: [] }], page: 1 },
    { type: "table", rows: [], page: 1 }, { type: "table", rows: [[], [cell(evil, { colSpan: -3, rowSpan: 99, header: true })], [null, cell("x", { colSpan: "2", rowSpan: NaN })]], page: 1 },
    { type: "image", name: "yok.png", share: 3, alt: evil, page: 1 }, { type: "image", name: "img1.png", share: NaN, alt: evil, page: 1 },
    drawing([`<g onclick="x()"><script>alert(1)</script><path d="M0 0" style="fill:url(http://a.b/c)" fill="url(#none)"/><text class="f-${evilFont} f-g_d0_f1">a < b & c &nbsp; &#0; &#x1;`,
      '<image href="https://example.org/x.png"/><image href="images/../../x"/><a href="https://example.org"><text>gizli</text></a>', "</g></g><!-- x --><"], { alt: "", share: -1 }),
    paragraph("مرحبا بالعالم"),
  ], { title: evil, model: { author: evil, language: 'tr" x="' } });
  assert.doesNotMatch(book.html, /<script|javascript:|data:|file:|onclick|example.org\/x.png|display:none/iu);
  assert.match(book.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.match(book.html, /<a href="https:\/\/example.org\/%22%3E%3Cscript%3E%7C%5B%5D/u);
  assert.match(book.html, /<p dir="rtl">مرحبا بالعالم<\/p>/u);
  assert.doesNotMatch(book.css, /display:none\} a\{/u);

  for (const blocks of [[], [paragraph("")], [heading(1, "", "x")], [note("n", "1", "Yalnız not")], [{ type: "table", rows: [[]], page: 1 }]]) {
    const empty = write(blocks, { title: "", model: { title: "\u0001" } });
    assert.match(empty.opf, /<dc:title>Adsız belge<\/dc:title>/u);
  }
  assert.match(write([heading(1, "İlk başlık")], { title: " ", model: { title: "" } }).opf, /<dc:title>İlk başlık<\/dc:title>/u);
});

test("flow: ids of drawings never collide", () => {
  const clip = '<clipPath id="c1"><path d="M0 0H9V9Z"/></clipPath><g clip-path="url(#c1)"><path d="M0 0H5" fill="#ffffff"/></g>';
  const { html } = write([heading(1, "Bir", "s1"), drawing([clip, clip]), drawing(clip)]);
  assert.equal(new Set(html.match(/clipPath id="[^"]*"/gu)).size, 3);
  // Light lines only: the drawing comes from a dark page.
  assert.match(html, /<rect [^>]*fill="#333333"\/>/u);
  assert.match(write([drawing('<path d="M0 0H5" stroke="#000000"/>')]).html, /<rect [^>]*fill="#ffffff"\/>/u);
});

test("flow: language and accessibility metadata say what is true", () => {
  assert.equal(guessLanguage(long), "tr");
  assert.equal(guessLanguage("It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. "), "en");
  assert.equal(guessLanguage("Der Mann ging in die Stadt, um dort ein neues Buch zu kaufen, das er am Abend lesen wollte."), null);
  assert.equal(guessLanguage(""), null);
  assert.equal(guessLanguage("Yağmur"), "tr");

  const plain = write([paragraph(long)]);
  assert.match(plain.opf, /<dc:language>tr<\/dc:language>/u);
  assert.match(plain.pages.get("part-001.xhtml").source, /lang="tr" xml:lang="tr"/u);
  assert.doesNotMatch(plain.opf, /visual|structuralNavigation/u);
  assert.match(plain.opf, /accessModeSufficient">textual</u);
  const image = alt => write([heading(1, "Başlık"), { type: "image", name: "img1.png", share: 1, alt, page: 7 }]);
  assert.match(image("Bir nokta").opf, /accessModeSufficient">textual<[\s\S]*structuralNavigation[\s\S]*alternativeText/u);
  const unnamed = image("");
  assert.match(unnamed.opf, /accessModeSufficient">textual,visual</u);
  assert.doesNotMatch(unnamed.opf, /alternativeText/u);
  assert.match(unnamed.html, /alt="Resim \(sayfa 7\)"/u);
  const english = write([paragraph(long)], { model: { language: "en-GB" } });
  assert.match(english.opf, /<dc:language>en-GB<\/dc:language>/u);
  assert.match(english.nav.source, /<h1>Contents<\/h1>/u);
});

test("flow: the same book gives the same bytes", () => {
  const blocks = [heading(1, "Bir", "a"), paragraph(long, run("1", { note: "n" })), note("n", "1", "Not"), drawing('<text class="f-g_d0_f1">x</text>')];
  assert.deepEqual(writeFlowEpub(makeModel(), makeBook(blocks), { now, id }), writeFlowEpub(makeModel(), makeBook(structuredClone(blocks)), { now, id }));
});

test("xml: links and escaping", () => {
  assert.equal(safeUrl("HTTP://Example.org"), "http://example.org/");
  assert.equal(safeUrl("mailto:a@b.org"), "mailto:a@b.org");
  for (const url of ["javascript:alert(1)", " java\nscript:alert(1)", "vbscript:x", "ftp://a.b", "//a.b", "a.html", "mailto:", "http://", "", null, undefined]) assert.equal(safeUrl(url), null, String(url));
  assert.equal(escapeXml('<a b="c">&\u0000\ud800\u{1f600}\r\n'), "&lt;a b=&quot;c&quot;&gt;&amp;\u{1f600}\n");
  const clean = source => cleanSvg(source, { newId: () => "n1", image: name => name === "a.png" ? "images/z.png" : null, font: () => "f1" });
  assert.equal(clean('<image href="images/a.png" width="1"/>'), '<image xlink:href="images/z.png" width="1"/>');
  assert.equal(clean('<g id="a"><use href="#a"/><path fill="url(\'#a\')" clip-path="url(#b)"/>'), '<g id="n1"><use xlink:href="#n1"/><path fill="url(#n1)" clip-path="none"/></g>');
  assert.equal(clean('<set id="a"/><g mask="url(#a)" style="mix-blend-mode:multiply"><use href="#a"/></g>'), '<g mask="none" style="mix-blend-mode:multiply"><use/></g>');
  assert.equal(clean("<foreignObject><g><text>x</text></g></foreignObject><text>y</text>"), "<text>y</text>");
});

test("preview: complete in itself, without scripts, links or requests", () => {
  const model = makeModel({ pages: [1, 2, 3].map(number => ({ number, width: 600, height: 800, links: [], items: [{ type: "text", svg: `<text class="f-g_d0_f1">Sayfa ${number}</text>` }, { type: "image", svg: '<image href="images/img1.png" width="1" height="1"/>' }] })) });
  const blocks = [heading(1, "Bir", "a"), paragraph("<script>", run("1", { note: "n" }), run("site", { href: "https://example.org" }), run("bölüm", { target: "a" })),
    { type: "image", name: "img1.png", share: 1, alt: "", page: 1 }, drawing('<text class="f-g_d0_f1">x</text>', { fonts: ["g_d0_f1"] }), ...Array.from({ length: 50 }, (_, index) => paragraph(`Paragraf ${index}.`)), note("n", "1", "Uzaktaki not")];
  const flow = previewFlow(model, makeBook(blocks), { limit: 10 });
  const fixed = previewFixed(model, { limit: 2 });
  for (const html of [flow, fixed]) {
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline';/u);
    assert.doesNotMatch(html, /<script|<a [^>]*href|https?:\/\/(?!www\.w3\.org)/u);
    assert.match(html, /xlink:href="data:image\/png;base64,iVBOR|src="data:image\/png;base64,iVBOR/u);
    assert.match(html, /url\(data:font\/ttf;base64,AAEAAAECAwQ=\)/u);
    assert.doesNotMatch(html, /"images\/|url\(fonts/u);
    assert.match(html, /Önizleme burada bitiyor/u);
  }
  assert.match(flow, /Paragraf 5\./u);
  assert.doesNotMatch(flow, /Paragraf 6\./u);
  assert.match(flow, /Uzaktaki not/u);
  assert.match(fixed, /Sayfa 2/u);
  assert.doesNotMatch(fixed, /Sayfa 3/u);

  // A picture that is too large is named instead.
  const images = new Map([["big.png", { width: 9, height: 9, type: "image/png", bytes: new Uint8Array(900_000) }]]);
  const small = previewFlow(makeModel({ images }), makeBook([{ type: "image", name: "big.png", share: 1, alt: "Harita", page: 1 }, paragraph("Sonra")]), { size: 200_000 });
  assert.ok(small.length < 200_000);
  assert.match(small, /Resim önizlemeye sığmadı[^<]*Harita[\s\S]*Sonra/u);
});

test("flow: what several fragments share is written once, with an id of its own", () => {
  const model = makeModel({ pages: [{ number: 1, width: 600, height: 800, items: [], links: [], defs: new Map([
    ["c1", '<clipPath id="c1"><path d="M0 0H9V9Z"/></clipPath>'], ["c2", '<mask id="c2"><g clip-path="url(#c1)"><path d="M1 1H9V9Z"/></g></mask>'], ["c3", '<clipPath id="c3"><path d="M7 7H9V9Z"/></clipPath>'],
  ]) }] });
  const book = { title: "Deneme", author: null, language: "tr", report: {}, blocks: [drawing(['<g mask="url(#c2)"><path d="M0 0H5"/></g>', '<g mask="url(#c2)"><path d="M0 0H6"/></g>'])] };
  const html = strFromU8(unzipSync(writeFlowEpub(model, book, { now: new Date(0) }))["EPUB/part-001.xhtml"]);
  assert.equal(html.match(/<mask /gu).length, 1);
  assert.equal(html.match(/<clipPath /gu).length, 1, "c3 is not needed");
  const [, mask] = /<mask id="(\w+)"/u.exec(html);
  assert.equal(html.split(`mask="url(#${mask})"`).length, 3);
  assert.match(html, new RegExp(`clip-path="url\\(#${/<clipPath id="(\w+)"/u.exec(html)[1]}\\)"`, "u"));
  assert.match(previewFlow(model, book), /<mask id/u);
});

test("preview: a page whose pictures do not fit is not shown empty", () => {
  const image = number => ({ type: "image", svg: `<image href="images/big${number}.png" width="1" height="1"/>` });
  const page = (number, items) => ({ number, width: 600, height: 800, links: [], items });
  const file = { type: "image/png", width: 1, height: 1, bytes: new Uint8Array(600_000) };
  const model = makeModel({ images: new Map([1, 2, 3].map(number => [`big${number}.png`, file])), pages: [1, 2, 3].map(number => page(number, [image(number)])) });
  const html = previewFixed(model, { size: 1_900_000 });
  assert.equal(html.match(/<svg /gu).length, 2);
  assert.equal(html.match(/<image /gu).length, 2);
  assert.match(html, /Önizleme burada bitiyor/u);
  const small = previewFixed(model, { size: 100_000 });
  assert.equal(small.match(/<svg /gu).length, 1);
  assert.match(small, /önizlemeye sığmadı/u);
});

test("links: a very long address does not hold up the book", () => {
  const start = performance.now();
  const url = safeUrl(`https://ornek.example/#${"aaaa#".repeat(20_000)}`);
  assert.ok(performance.now() - start < 1000);
  assert.equal(url, `https://ornek.example/#${"aaaa%23".repeat(20_000)}`);
  assert.equal(safeUrl("https://ornek.example/a?b=1#c#d"), "https://ornek.example/a?b=1#c%23d");
});
