import assert from "node:assert/strict";
import test from "node:test";

import { curve, image, kinds, layout, line, makeModel, of, paragraph, plain, rectangle, text, texts } from "./layout-helpers.mjs";
import { captionStart, contentsTitle, notesTitle, titleLabel, titleLabelFirst } from "../../src/epub/layout/text.js";
import { buildBook } from "../../src/epub/layout/index.js";

// A raised sign.
const sup = (content, x, base) => text(content, x, base - 3.5, { size: 6 });
const startsWith = (value, start) => assert.ok(value.startsWith(start), `"${value.slice(0, 60)}" should start with "${start}"`);

// --- Paragraphs ---

test("joins the lines of a paragraph and separates indented paragraphs", () => {
  const book = layout([[...paragraph(60, 5), ...paragraph(120, 5, { indent: 15, seed: 7 }), ...paragraph(180, 4, { indent: 15, seed: 3 })]]);
  assert.equal(kinds(book), "paragraph paragraph paragraph");
});

test("separates paragraphs that only have a gap between them", () => {
  const book = layout([[...paragraph(60, 5, { last: 1 }), ...paragraph(126, 5, { seed: 7 })]]);
  assert.equal(of(book, "paragraph").length, 2);
});

test("keeps a paragraph together that goes on on the next page behind head and page number", () => {
  const page = (number, lines) => [text("Kitap Adı", 180, 25, { size: 8 }), ...lines, text(String(number), 198, 580, { size: 8 })];
  const book = layout([
    page(1, [...paragraph(60, 6), ...paragraph(132, 34, { indent: 15, open: true })]),
    page(2, [...paragraph(60, 5, { seed: 5 }).map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() }), ...paragraph(120, 6, { indent: 15 })]),
    page(3, paragraph(60, 6, { indent: 15 })),
    page(4, paragraph(60, 6, { indent: 15 })),
  ]);
  assert.equal(of(book, "paragraph").length, 5);
  assert.deepEqual(book.report.removed.heads.map(head => [head.text, head.pages.length]), [["Kitap Adı", 4]]);
  assert.equal(book.report.removed.pageNumbers, 4);
});

test("does not join a new paragraph at the top of a page to a finished one", () => {
  const book = layout([paragraph(60, 6), paragraph(60, 6, { seed: 4 })]);
  assert.equal(of(book, "paragraph").length, 2);
});

test("text beside a picture stays one paragraph when its right edge moves", () => {
  const narrow = paragraph(60, 5, { letters: 28, open: true });
  const wide = paragraph(120, 5, { seed: 15 }).map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() });
  const book = layout([[image("a.png", [200, 50, 300, 112]), ...narrow, ...wide]]);
  assert.equal(of(book, "paragraph").length, 1);
  assert.equal(of(book, "image").length, 1);
});

test("text with a ragged right edge is not cut at short lines", () => {
  const lines = ["Bu satır biraz daha kısa olarak bitiyor ve", "aynı paragrafın ikinci satırı olarak sürüp gidiyor", "sonraki satır yine kısa kalıyor çünkü",
    "karşılaştırılabilirliklerinin gibi kelimeler", "satıra sığmıyor ve alta geçiyor."];
  const book = layout([lines.map((content, index) => text(content, 50, 60 + index * 13))]);
  assert.deepEqual(texts(book, "paragraph"), [lines.join(" ")]);
});

test("short lines of a poem stay apart", () => {
  const verse = ["Akşam olur, sular kararır", "Bir gemi geçer uzaktan", "Kimse bilmez nereye", "Yalnız martılar bilir"];
  const book = layout([[...paragraph(60, 8), ...verse.map((content, index) => text(content, 90, 175 + index * 12)), ...paragraph(240, 8)]]);
  assert.equal(of(book, "paragraph").length, 6);
});

test("speech that opens with a dash is text and no list", () => {
  const speech = Array.from({ length: 9 }, (_, index) => text(`– Nereye gidiyorsun ${"abcdefghi"[index]}?`, 65, 140 + index * 12));
  const book = layout([[...paragraph(60, 6), ...speech, ...paragraph(250, 6, { indent: 15 })]]);
  assert.equal(of(book, "list").length, 0);
  assert.equal(texts(book, "paragraph").filter(value => value.startsWith("–")).length, 9);
});

// --- Hyphens ---

const hyphenated = (first, second, rest = [], options = {}) => plain(layout([[
  text(`Uzun bir satırın sonunda duran kelime burada ${first}`, 50, 60, { width: 250 }), text(`${second} ve cümle burada sona eriyor.`, 50, 72),
  ...rest.map((content, index) => text(content, 50, 110 + index * 40)),
]], options).blocks[0].runs);

test("joins words that were cut at the line end", () => {
  assert.match(hyphenated("kütüpha-", "nesinde"), /kütüphanesinde/);
  assert.match(hyphenated("a\u00ad", "raştırma"), /araştırma/);
});

test("keeps the hyphen of names, numbers and words the book writes with one", () => {
  assert.match(hyphenated("Osmanlı-", "Rus savaşı"), /Osmanlı-Rus/);
  assert.match(hyphenated("1914-", "1918 yılları"), /1914-1918/);
  assert.match(hyphenated("well-", "known", ["This well-known word is in the middle of a line."], { language: "en" }), /well-known/);
  assert.match(hyphenated("under-", "stand", ["You understand this in the middle of a line."], { language: "en" }), /understand/);
});

test("finds a Turkish word again whatever case its letters have", () => {
  // "IŞIK-ÇI" and "ışık-çı" are the same word only with Turkish rules.
  assert.match(hyphenated("ışık-", "çı", ["IŞIK-ÇI böyle yazılan bir kelimedir ve öyle kalır."], { language: "tr" }), /ışık-çı/);
});

test("an address goes on in the next line without a space", () => {
  const link = { url: "https://ornek.com.tr/belgeler/uzun-adres.html", page: null, y: null };
  const book = layout([{ items: [text("Ayrıntılar için bakınız: https://Ornek.com.", 50, 60, { width: 250 }), text("tr/belgeler/uzun-adres.html adresi.", 50, 72)],
    links: [{ ...link, box: [170, 50, 300, 63] }, { ...link, box: [50, 63, 185, 75] }] }]);
  assert.match(plain(book.blocks[0].runs), /https:\/\/Ornek\.com\.tr\/belgeler\/uzun-adres\.html adresi/);
  assert.equal(book.blocks[0].runs.find(run => run.href).href, link.url);
});

// --- Reading order ---

const column = (x, base, lines, seed, options = {}) => paragraph(base, lines, { x, letters: 32, seed, ...options });

test("reads two columns one after the other, with a full-width title above", () => {
  const book = layout([[text("Tam Genişlikte Başlık Burada", 50, 50, { size: 18, bold: true }),
    ...column(40, 90, 20, 0, { open: true }), ...column(215, 90, 20, 10).map((item, index) => index ? item : { ...item, text: `sağ ${item.text.slice(4)}` })]]);
  assert.equal(kinds(book), "h1 paragraph");
  assert.ok(plain(book.blocks[1].runs).indexOf("sağ ") > 500);
});

test("reads three columns from left to right although they were painted in another order", () => {
  const three = [40, 160, 280].map((x, index) => paragraph(60, 14, { x, letters: 20, seed: index * 7 }).map((item, at) => at ? item : { ...item, text: `K${index + 1}${item.text.slice(2)}` }));
  const book = layout([[...three[2], ...three[0], ...three[1]]]);
  assert.deepEqual(texts(book, "paragraph").map(value => value.slice(0, 2)), ["K1", "K2", "K3"]);
});

test("a heading below two columns that spans the page comes after both", () => {
  const book = layout([[...column(40, 60, 12, 0), ...column(215, 60, 12, 5), text("Sonraki Bölüm", 40, 230, { size: 14, bold: true }),
    ...paragraph(250, 8, { x: 40, letters: 67 })]]);
  assert.equal(kinds(book), "paragraph paragraph h1 paragraph");
});

test("a note in the margin does not cut the text beside it", () => {
  const book = layout([[...paragraph(60, 30, { x: 130, letters: 48 }), ...paragraph(100, 4, { x: 30, letters: 22, size: 7, step: 9 })]]);
  assert.equal(kinds(book), "paragraph paragraph");
  assert.equal(of(book, "paragraph")[0].runs.length, 1);
  assert.ok(plain(book.blocks[0].runs).length > 1000);
});

test("labels with explanations beside them are read row by row", () => {
  const rows = ["Genişlik", "Yükseklik", "Renk"].flatMap((label, index) => [text(label, 50, 60 + index * 50, { bold: true }),
    ...paragraph(60 + index * 50, 3, { x: 150, letters: 36, seed: index * 4 })]);
  const book = layout([rows]);
  assert.deepEqual(texts(book, "paragraph").map(value => value.split(" ")[0]), ["Genişlik", "Yükseklik", "Renk"]);
});

test("follows the tags of the PDF where they disagree with the places on the page", () => {
  const left = column(40, 60, 8, 0).map(item => ({ ...item, mark: "m2" }));
  const right = column(215, 60, 8, 5).map(item => ({ ...item, mark: "m1" }));
  const structure = { role: "Root", children: [{ role: "P", children: [{ id: "m1" }] }, { role: "P", children: [{ id: "m2" }] }] };
  const book = layout([{ items: [...left, ...right], structure }]);
  assert.equal(texts(book, "paragraph")[0], texts(layout([right]), "paragraph")[0]);
});

// --- Running heads ---

test("removes heads that change with the chapter and stand left and right in turn", () => {
  const pages = Array.from({ length: 12 }, (_, index) => {
    const chapter = `Bölüm ${1 + Math.floor(index / 4)}: ${["Giriş", "Yöntem", "Sonuç"][Math.floor(index / 4)]}`;
    const head = index % 2 ? [text(String(index + 1), 50, 30, { size: 9 }), text(chapter, 200, 30, { size: 9 })] : [text(chapter, 50, 30, { size: 9 }), text(String(index + 1), 290, 30, { size: 9 })];
    return [...head, ...paragraph(70, 20, { seed: index })];
  });
  const book = layout(pages);
  assert.ok(!book.blocks.some(block => /Bölüm/.test(plain(block.runs))));
  assert.equal(book.report.removed.pageNumbers, 12);
  assert.equal(book.report.words.missing.length, 0);
});

test("removes Roman page numbers and numbers such as 3 / 12", () => {
  const roman = ["i", "ii", "iii", "iv", "v", "vi"].map((number, index) => [...paragraph(70, 20, { seed: index }), text(number, 195, 580)]);
  assert.equal(of(layout(roman), "paragraph").length, 6);
  const total = Array.from({ length: 6 }, (_, index) => [...paragraph(70, 20, { seed: index }), text(`Sayfa ${index + 1} / 6`, 180, 580)]);
  const book = layout(total);
  assert.equal(of(book, "paragraph").length, 6);
  assert.equal(book.report.removed.pageNumbers, 6);
});

test("keeps the last line of a page, a word that often opens a page, and a year at the page edge", () => {
  const pages = Array.from({ length: 10 }, (_, index) => [text("Üst Bilgi", 50, 30, { size: 8 }), text(index % 4 ? ["Bir", "İki", "Üç"][index % 3] + " kelime".repeat(index) : "Örnek:", 50, 60),
    ...paragraph(90, 30, { seed: index, last: 1 }), text(index === 4 ? "1984" : `son satır ${"abcdefghij"[index]} burada`, 50, 570)]);
  const book = layout(pages);
  assert.deepEqual(book.report.removed.heads.map(head => head.text), ["Üst Bilgi"]);
  const all = book.blocks.map(block => plain(block.runs)).join("\n");
  assert.equal(all.match(/Örnek:/g).length, 3);
  assert.equal(all.match(/son satır/g).length, 9);
  assert.match(all, /1984/);
});

test("keeps the lines of a form that is the same on every page", () => {
  const form = name => [text("Başvuru formu", 50, 60), text("Adı ve soyadı:", 50, 74), text(name, 130, 74), text("Doğum yeri:", 50, 88), ...paragraph(120, 5)];
  const book = layout([form("Ayşe"), form("Mehmet"), form("Zeynep")]);
  assert.deepEqual(book.report.removed.heads, []);
  assert.equal(book.report.words.missing.length, 0);
});

test("the title of a scanned document stays although the running head has the same words", () => {
  const scan = items => [image("p.png", [0, 0, 400, 600]), ...items.map(item => ({ ...item, invisible: true, size: item.size * (0.97 + (item.base % 7) / 100) }))];
  const head = text("Yıllık Faaliyet Raporu", 50, 40, { size: 9 });
  const book = layout([scan([text("Yıllık Faaliyet Raporu", 50, 62, { size: 22 }), ...paragraph(100, 20)]), scan([head, ...paragraph(100, 20)]), scan([head, ...paragraph(100, 20)]), scan([head, ...paragraph(100, 20)])]);
  assert.equal(plain(book.blocks[0].runs), "Yıllık Faaliyet Raporu");
  assert.equal(book.blocks[0].type, "heading");
  assert.deepEqual(book.report.removed.heads.map(item => item.pages), [[2, 3, 4]]);
});

// --- Headings ---

test("finds headings and their levels by type size and weight", () => {
  const page = seed => [text("Büyük Başlık", 50, 60, { size: 18, bold: true }), ...paragraph(90, 6, { seed }), text("Küçük Başlık", 50, 185, { size: 13, bold: true }), ...paragraph(205, 6, { seed })];
  const book = layout([page(0), page(3)]);
  assert.equal(kinds(book), "h1 paragraph h2 paragraph h1 paragraph h2 paragraph");
});

test("bookmarks give level and place of a heading, also for bold type of the text size", () => {
  const outline = [{ title: "1 Giriş", level: 1, page: 1, y: null }, { title: "1.1 Amaç", level: 2, page: 1, y: null }, { title: "2 Yöntem", level: 1, page: 2, y: null }];
  const book = layout([[text("1", 50, 60, { size: 14, bold: true }), text("Giriş", 70, 60, { size: 14, bold: true }), ...paragraph(90, 6), text("1.1 Amaç", 50, 180, { bold: true }), ...paragraph(200, 6),
    text("Kalın bir satır", 50, 290, { bold: true }), ...paragraph(302, 6)], [text("2 Yöntem", 50, 60, { size: 14, bold: true }), ...paragraph(90, 6)]], { outline });
  assert.deepEqual(of(book, "heading").map(block => [block.level, plain(block.runs)]), [[1, "1 Giriş"], [2, "1.1 Amaç"], [1, "2 Yöntem"]]);
});

test("a heading over two lines is one heading, and a chapter label belongs to its title", () => {
  const book = layout([[text("BÖLÜM 2", 150, 60, { size: 11 }), text("Uzun Bir Başlığın", 60, 90, { size: 18, bold: true }), text("İkinci Satırı", 60, 111, { size: 18, bold: true }), ...paragraph(160, 12)]]);
  assert.deepEqual(texts(book, "heading"), ["BÖLÜM 2 Uzun Bir Başlığın İkinci Satırı"]);
});

test("bold words that open a paragraph, code and large quotations are no headings", () => {
  const book = layout([[...paragraph(60, 5), text("Uyarı.", 50, 135, { bold: true }), text("Bu satırın başı kalın yazılmıştır ve sürer.", 83, 135), ...paragraph(160, 5),
    text("komut --secenek", 70, 240, { mono: true, bold: true }), ...paragraph(270, 5), text("Büyük harflerle dizilmiş uzun bir alıntı cümlesi.", 50, 355, { size: 14, width: 240 }), ...paragraph(390, 5)]]);
  assert.equal(of(book, "heading").length, 0);
});

test("the printed contents become a list of links without dots and page numbers", () => {
  const entries = [["Giriş", 1], ["Yöntem", 2], ["Bulgular", 2], ["Sonuç", 3]];
  const contents = [text("İçindekiler", 50, 60, { size: 16, bold: true }), ...entries.flatMap(([title, page], index) => [text(`${title} ${". ".repeat(20)}`, 50, 100 + index * 14), text(String(page + 1), 295, 100 + index * 14)])];
  const chapter = title => [text(title, 50, 60, { size: 16, bold: true }), ...paragraph(90, 8)];
  const book = layout([contents, chapter("Giriş"), [...chapter("Yöntem"), text("Bulgular", 50, 220, { size: 16, bold: true }), ...paragraph(250, 8)], chapter("Sonuç")]);
  const [list] = of(book, "list");
  assert.deepEqual(list.items.map(item => plain(item.runs)), entries.map(([title]) => title));
  const ids = new Map(of(book, "heading").map(block => [block.id, plain(block.runs)]));
  assert.deepEqual(list.items.map(item => ids.get(item.runs[0].target)), entries.map(([title]) => title));
  assert.equal(of(book, "heading").length, 5);
  assert.equal(book.report.removed.pageNumbers, 0);
});

test("Turkish capitals are recognized in titles, labels and captions", () => {
  assert.ok(contentsTitle.test("İÇİNDEKİLER") && contentsTitle.test("İçindekiler") && notesTitle.test("DİPNOTLAR"));
  assert.ok(titleLabel.test("KISIM II") && titleLabel.test("BÖLÜM 3") && titleLabelFirst.test("ALTINCI KISIM"));
  assert.ok(captionStart.test("ŞEKİL 2. Köprü") && captionStart.test("ÇİZELGE 1") && !captionStart.test("Şekilde görüldüğü gibi"));
});

test("printed contents without dots are no table", () => {
  const entries = [["Giriş", 2], ["Yöntem", 3], ["Bulgular", 4], ["Sonuç", 5]];
  const contents = [text("İçindekiler", 50, 60, { size: 16, bold: true }), ...entries.flatMap(([title, page], index) => [text(title, 50, 100 + index * 14), text(String(page), 295, 100 + index * 14)])];
  const book = layout([contents, ...entries.map(([title], index) => [text(title, 50, 60, { size: 16, bold: true }), ...paragraph(90, 8, { seed: index })])]);
  assert.equal(of(book, "table").length, 0);
  assert.deepEqual(of(book, "list")[0].items.map(item => plain(item.runs)), entries.map(([title]) => title));
  assert.ok(of(book, "list")[0].items.every(item => item.runs[0].target));
});

test("numbered notes at the end of a chapter are linked", () => {
  const book = layout([[text("Bu cümlenin bir notu var", 50, 60), sup("1", 172, 60), text(" ve bunun da", 176, 60), sup("2", 238, 60), text(".", 242, 60), ...paragraph(100, 8),
    text("Notlar", 50, 260, { size: 14, bold: true }), text("1. Birinci kaynak.", 50, 290), text("2. İkinci kaynak.", 50, 303)]]);
  const notes = of(book, "note");
  assert.deepEqual(notes.map(note => [note.marker, plain(note.runs)]), [["1", "Birinci kaynak."], ["2", "İkinci kaynak."]]);
  assert.deepEqual(book.blocks[0].runs.filter(run => run.sup).map(run => run.note), notes.map(note => note.id));
});

// --- Lists ---

test("bullets as letters, as shapes and lists inside lists", () => {
  const item = (label, content, x, base) => [text(label, x, base), text(content, x + 12, base)];
  const book = layout([[...paragraph(60, 4), ...item("•", "Birinci madde", 60, 125), ...item("◦", "İç madde", 80, 138), ...item("◦", "İkinci iç madde", 80, 151), ...item("•", "Üçüncü madde", 60, 164), ...paragraph(195, 4)]]);
  const [list] = of(book, "list");
  assert.deepEqual(list.items.map(entry => plain(entry.runs)), ["Birinci madde", "Üçüncü madde"]);
  assert.deepEqual(list.items[0].children.items.map(entry => plain(entry.runs)), ["İç madde", "İkinci iç madde"]);
  const shapes = layout([[...paragraph(60, 4), curve([60, 119, 64, 123]), text("Birinci madde", 72, 125), curve([60, 132, 64, 136]), text("İkinci madde", 72, 138)]]);
  assert.deepEqual(of(shapes, "list")[0].items.map(entry => plain(entry.runs)), ["Birinci madde", "İkinci madde"]);
});

test("numbered lists keep their start, and a number that opens a line of text is no list", () => {
  const book = layout([[...paragraph(60, 4), text("3. Üçüncü madde", 60, 125), text("4. Dördüncü madde", 60, 138), text("5. Beşinci madde", 60, 151)]]);
  const [list] = of(book, "list");
  assert.equal(list.ordered, true);
  assert.equal(list.start, 3);
  assert.equal(list.items.length, 3);
  const sentence = layout([[text("Bu olay çok uzun yıllar önce yaşandı ve tarih", 50, 60, { width: 250 }), text("12. yüzyıl olarak kayıtlara geçti.", 50, 72)]]);
  assert.equal(kinds(sentence), "paragraph");
});

test("a list item goes on in its next lines and on the next page", () => {
  const book = layout([[...paragraph(60, 4), text("•", 60, 560), text("Bu madde sayfanın sonunda başlıyor ve", 72, 560, { width: 228 })], [text("öteki sayfada bitiyor.", 72, 60), text("•", 60, 73), text("Son madde", 72, 73), ...paragraph(110, 5)]]);
  assert.deepEqual(of(book, "list").flatMap(list => list.items.map(item => plain(item.runs))), ["Bu madde sayfanın sonunda başlıyor ve öteki sayfada bitiyor.", "Son madde"]);
});

// --- Notes ---

test("links a note both ways and leaves x² alone", () => {
  const book = layout([[...paragraph(60, 5), text("Alan x", 50, 130), sup("2", 80, 130), text(" kadar büyür ve bu bilinen", 84, 130), sup("2", 215, 130), text(" bir sonuçtur.", 219, 130), ...paragraph(160, 25),
    line(50, 520, 130, 520), sup("2", 50, 532), text("Ayrıntılı bilgi için kaynağa bakınız.", 55, 532, { size: 8 })]]);
  const [note] = of(book, "note");
  assert.equal(note.marker, "2");
  assert.equal(plain(note.runs), "Ayrıntılı bilgi için kaynağa bakınız.");
  const linked = book.blocks.flatMap(block => block.runs || []).filter(run => run.sup);
  assert.deepEqual(linked.map(run => run.note), [undefined, note.id]);
});

test("exponents alone never become notes", () => {
  const book = layout([[text("Yüzey 45 km", 50, 60), sup("2", 105, 60), text(" ve hacim x", 109, 60), sup("3", 164, 60), text(" olur.", 168, 60), ...paragraph(100, 6)]]);
  assert.equal(of(book, "note").length, 0);
  assert.ok(book.blocks[0].runs.filter(run => run.sup).every(run => !run.note));
});

// --- Code ---

test("program text keeps its lines, indents and empty lines", () => {
  const code = ["def topla(a, b):", "    sonuc = a + b", null, "    return sonuc"];
  const book = layout([[...paragraph(60, 5), ...code.flatMap((content, index) => content ? [text(content.trim(), 60 + (content.length - content.trimStart().length) * 5.4, 140 + index * 11, { mono: true, size: 9 })] : []), ...paragraph(200, 5)]]);
  assert.deepEqual(of(book, "code")[0].lines, ["def topla(a, b):", "    sonuc = a + b", "", "    return sonuc"]);
});

test("a book set in a type of fixed width is no program", () => {
  const book = layout([paragraph(60, 30, { mono: true, font: "mono", letters: 42, size: 10 })]);
  assert.equal(of(book, "code").length, 0);
});

// --- Tables ---

const cells = (rows, xs, top, height, options = {}) => rows.flatMap((row, index) => row.map((content, column) => content && text(content, xs[column] + 4, top + index * height + height - 4, { bold: index === 0 && options.head })).filter(Boolean));
const grid = (xs, ys) => [...ys.map(y => line(xs[0], y, xs.at(-1), y)), ...xs.map(x => line(x, ys[0], x, ys.at(-1)))];
const rowsOf = table => table.rows.map(row => row.map(cell => plain(cell.runs)));
const data = [["Yıl", "Sayı", "Not"], ["2021", "120", "iyi"], ["2022", "135", "orta"], ["2023", "150", "iyi"]];

test("rebuilds a table from its lines, with head and merged cells", () => {
  const book = layout([[...paragraph(60, 4), ...grid([50, 120, 200, 300], [120, 136, 152, 168, 184]), ...cells(data, [50, 120, 200], 120, 16, { head: true }), ...paragraph(220, 4)]]);
  const [table] = of(book, "table");
  assert.deepEqual(rowsOf(table), data);
  assert.deepEqual(table.rows.map(row => row[0].header), [true, false, false, false]);
  const merged = layout([[line(50, 100, 300, 100), line(50, 116, 300, 116), line(50, 132, 300, 132), line(50, 100, 50, 132), line(300, 100, 300, 132), line(170, 116, 170, 132),
    text("Birleşik başlık", 60, 112), text("sol", 60, 128), text("sağ", 180, 128), ...paragraph(160, 4)]]);
  assert.deepEqual(of(merged, "table")[0].rows.map(row => row.map(cell => [plain(cell.runs), cell.colSpan])), [[["Birleşik başlık", 2]], [["sol", 1], ["sağ", 1]]]);
});

test("a table without outer lines, with stripes, and with level lines only", () => {
  const xs = [50, 120, 200];
  const open = layout([[...[120, 136, 152, 168, 184].map(y => line(50, y, 300, y)), line(120, 120, 120, 184), line(200, 120, 200, 184), ...cells(data, xs, 120, 16), ...paragraph(220, 4)]]);
  assert.deepEqual(rowsOf(of(open, "table")[0]), data);
  const rules = layout([[...paragraph(60, 4), line(50, 120, 300, 120), line(50, 136, 300, 136), line(50, 184, 300, 184), ...cells(data, xs, 120, 16), ...paragraph(220, 4)]]);
  assert.deepEqual(rowsOf(of(rules, "table")[0]), data);
  const stripes = layout([[...[0, 1, 2, 3].flatMap(row => [50, 120, 200].map((x, column) => rectangle([x, 120 + row * 16, [120, 200, 300][column], 136 + row * 16], { fill: row % 2 ? "#ddeeff" : "#eeeeee" }))), ...cells(data, xs, 120, 16), ...paragraph(220, 4)]]);
  assert.deepEqual(rowsOf(of(stripes, "table")[0]), data);
});

test("a grid whose text runs over its lines is no table and is reported", () => {
  const long = [0, 1, 2, 3].flatMap(row => [text("Bu metin çizgilerin üzerinden geçip gider", 55, 132 + row * 16), text("burada da", 262, 132 + row * 16)]);
  const book = layout([[...paragraph(60, 4), ...grid([50, 120, 200, 300], [120, 136, 152, 168, 184]), ...long, ...paragraph(220, 4)]]);
  assert.equal(of(book, "table").length, 0);
  assert.deepEqual(book.report.uncertain, [{ page: 1, kind: "table", detail: "lines without clear cells" }]);
  assert.equal(book.report.words.missing.length, 0);
});

test("a table over two pages becomes one, without the repeated head", () => {
  const xs = [50, 120, 200, 300];
  const page = rows => [...grid(xs, Array.from({ length: rows.length + 1 }, (_, index) => 60 + index * 16)), ...cells(rows, xs, 60, 16, { head: true })];
  const book = layout([[...page(data)], [...page([data[0], ["2024", "160", "iyi"]]), ...paragraph(140, 5)]]);
  assert.equal(of(book, "table").length, 1);
  assert.deepEqual(rowsOf(of(book, "table")[0]), [...data, ["2024", "160", "iyi"]]);
  assert.equal(book.report.words.missing.length, 0);
});

test("two tables that touch stay two", () => {
  const second = [["Birleşik", ""], ["a", "b"]];
  const book = layout([[...grid([50, 120, 200, 300], [120, 136, 152, 168, 184]), ...cells(data, [50, 120, 200], 120, 16),
    ...grid([50, 170, 300], [184, 200, 216]), ...cells(second, [50, 170], 184, 16), ...paragraph(250, 4)]]);
  assert.deepEqual(of(book, "table").map(table => table.rows[0].length), [3, 2]);
});

test("aligned numbers without lines are a table, also when the titles stand to the left of them", () => {
  const rows = [["Ay", "Gelir", "Gider"], ["Ocak", "85", "25"], ["Şubat", "68", "27"], ["Mart", "56", "61"]];
  const items = rows.flatMap((row, index) => row.map((content, column) => text(content, column && index ? 50 + column * 60 + 45 - content.length * 5 : 50 + column * 60, 130 + index * 15)));
  const book = layout([[...paragraph(60, 4), ...items, ...paragraph(220, 4)]]);
  assert.deepEqual(rowsOf(of(book, "table")[0]), rows);
});

test("two columns of text are no table, and a frame around text is none either", () => {
  assert.equal(of(layout([[...column(40, 60, 12, 0), ...column(215, 60, 12, 5)]]), "table").length, 0);
  const framed = layout([[...paragraph(60, 4), rectangle([45, 110, 305, 180], { stroke: "#000000", fill: "#eeeeee" }), ...paragraph(130, 4, { seed: 3 }), ...paragraph(210, 4)]]);
  assert.equal(kinds(framed), "paragraph paragraph paragraph");
});

// --- Pictures and drawings ---

test("a drawing keeps its labels, gets its caption and does not cut the text around it", () => {
  const drawing = [line(80, 200, 80, 120), line(80, 200, 260, 200), curve([100, 140, 130, 199]), curve([150, 160, 180, 199]), text("2021", 100, 210, { size: 7 }), text("2022", 150, 210, { size: 7 })];
  const book = layout([[...paragraph(60, 4, { open: true }), ...drawing, text("Şekil 1. Yıllara göre sayılar", 90, 232, { size: 9 }),
    ...paragraph(260, 4, { seed: 9 }).map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() })]]);
  assert.equal(kinds(book), "paragraph drawing");
  const [figure] = of(book, "drawing");
  assert.equal(plain(figure.caption), "Şekil 1. Yıllara göre sayılar");
  assert.match(figure.svg.join(""), /2021.*2022/s);
  assert.deepEqual(figure.fonts, ["serif"]);
});

test("a sentence that mentions a figure is no caption", () => {
  const book = layout([[image("a.png", [100, 60, 250, 160]), text("Şekil 1 bu durumu açıkça gösterir ve metin burada", 50, 185, { width: 250 }), text("devam ederek paragrafı tamamlar.", 50, 197)]]);
  assert.equal(kinds(book), "image paragraph");
  assert.equal(of(book, "image")[0].caption, undefined);
});

test("page backgrounds, underlines and rules are no drawings", () => {
  const book = layout([[rectangle([0, 0, 400, 600], { fill: "#fffbe6" }), text("Altı çizili kelime", 50, 60), line(50, 62, 140, 62), line(50, 80, 350, 80), ...paragraph(110, 6)]]);
  assert.equal(of(book, "drawing").length, 0);
});

test("a chapter title on a coloured banner with a logo is text", () => {
  const book = layout([[rectangle([40, 40, 360, 70], { fill: "#000080" }), image("logo.png", [330, 42, 356, 68]), text("Giriş", 50, 62, { size: 18, color: "#ffffff" }), ...paragraph(100, 8)]]);
  assert.equal(texts(book, "heading")[0], "Giriş");
  assert.equal(of(book, "image").length, 1);
});

test("a formula in two dimensions stays a drawing, a power stays text", () => {
  const book = layout([[...paragraph(60, 4), text("y =", 120, 140, { font: "math" }), text("a + b", 150, 132, { font: "math" }), line(148, 136, 180, 136), text("c", 160, 147, { font: "math" }), ...paragraph(180, 4)]]);
  assert.equal(kinds(book), "paragraph drawing paragraph");
  assert.match(of(book, "drawing")[0].alt, /y =/);
});

test("a picture that returns on every page is kept once", () => {
  const book = layout(Array.from({ length: 5 }, (_, index) => [image("logo.png", [330, 20, 370, 45]), ...paragraph(80, 12, { seed: index })]));
  assert.equal(of(book, "image").length, 1);
  assert.equal(of(book, "paragraph").length, 5);
});

test("text at an angle that belongs to no drawing is not lost", () => {
  const book = layout([[...paragraph(60, 8), { ...text("TASLAK", 300, 300), angle: 45 }]]);
  assert.ok(texts(book, "paragraph").includes("TASLAK"));
  assert.equal(book.report.uncertain[0].kind, "rotated");
});

test("a page that lies on its side is read like the others", () => {
  // The same page, turned by a quarter.
  const turned = paragraph(60, 8).map(item => ({ ...item, angle: 90, box: [400 - item.box[3], item.box[0], 400 - item.box[1], item.box[2]], start: [400 - item.base, item.box[0]], base: item.box[0] }));
  assert.deepEqual(texts(layout([turned]), "paragraph"), texts(layout([paragraph(60, 8)]), "paragraph"));
});

// --- Type ---

test("keeps bold, italic, fixed width, raised and lowered letters", () => {
  const book = layout([[text("Su H", 50, 60), text("2", 70, 62, { size: 6.5 }), text("O ve ", 74, 60), text("kalın", 99, 60, { bold: true }), text(" ile ", 124, 60), text("eğik", 149, 60, { italic: true }), text(" ya da ", 169, 60), text("kod", 204, 60, { mono: true }), text(" olur.", 222, 60), ...paragraph(100, 6)]]);
  const { runs } = book.blocks[0];
  assert.equal(plain(runs), "Su H2O ve kalın ile eğik ya da kod olur.");
  assert.equal(runs.find(run => run.sub).text, "2");
  assert.equal(runs.find(run => run.bold).text, "kalın");
  assert.equal(runs.find(run => run.italic).text, "eğik");
  assert.equal(runs.find(run => run.mono).text, "kod");
});

test("a large first letter goes back to its word", () => {
  const lines = paragraph(60, 6);
  const book = layout([[text("S", 50, 82, { size: 40, width: 24 }), ...lines.map((item, index) => index < 2 ? text(index ? item.text.slice(6) : item.text.slice(1), 78, item.base, { width: 222 }) : item), ...paragraph(150, 8, { indent: 15 })]]);
  startsWith(plain(book.blocks[0].runs), "Sabah erken");
  assert.equal(of(book, "paragraph").length, 2);
});

test("an ornament between paragraphs is a break", () => {
  const book = layout([[...paragraph(60, 5), text("* * *", 162, 145), ...paragraph(175, 5)]]);
  assert.equal(kinds(book), "paragraph break paragraph");
});

// --- Scans and other pages ---

test("a scan with recognized text gives the text and leaves out the photo", () => {
  const book = layout([[image("tarama.png", [0, 0, 400, 600]), ...paragraph(60, 10).map(item => ({ ...item, invisible: true }))]]);
  assert.equal(kinds(book), "paragraph");
  assert.equal(book.report.uncertain[0].kind, "ocr");
  assert.equal(book.report.images.missing.length, 0);
});

test("a scan without text keeps the photo and is reported", () => {
  const book = layout([[image("tarama.png", [0, 0, 400, 600])], paragraph(60, 6)]);
  assert.equal(kinds(book), "image paragraph");
  assert.deepEqual(book.report.uncertain, [{ page: 1, kind: "scan", detail: "no text" }]);
});

test("links inside the PDF lead to the heading they mean", () => {
  const first = { items: [text("Bkz. İkinci Bölüm", 50, 60), ...paragraph(100, 5)], links: [{ box: [75, 50, 140, 63], url: null, page: 2, y: 50 }] };
  const book = layout([first, [text("İkinci Bölüm", 50, 60, { size: 16, bold: true }), ...paragraph(90, 5)]]);
  const link = book.blocks[0].runs.find(run => run.target);
  assert.equal(link.text, "İkinci Bölüm");
  assert.equal(link.target, of(book, "heading")[0].id);
});

test("an empty document and empty pages do no harm", () => {
  assert.deepEqual(buildBook(makeModel([])).blocks, []);
  assert.equal(kinds(layout([[], paragraph(60, 5), []])), "paragraph");
});
