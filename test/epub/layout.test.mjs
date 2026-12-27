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

test("removes heads in small capitals and numbers that stand at the foot of opening pages only", () => {
  const capitals = (content, x) => content.split(" ").flatMap((word, index, all) => {
    const from = x + all.slice(0, index).join(" ").length * 5 + (index ? 5 : 0);
    return [text(word[0], from, 30, { size: 10 }), text(word.slice(1).toLocaleUpperCase("tr"), from + 5, 30, { size: 8, width: word.length * 5 - 6 })];
  });
  const chapters = ["Eski Yollar", "Taş Köprüler", "Büyük Kemerler", "Yeni Geçitler"];
  const pages = Array.from({ length: 16 }, (_, index) => index % 4 === 0
    ? [text(chapters[index / 4], 50, 90, { size: 18, bold: true }), ...paragraph(120, 20, { seed: index }), text(String(index + 1), 172, 580)]
    : [...capitals(chapters[Math.floor(index / 4)], 50), text(String(index + 1), 290, 30), ...paragraph(70, 24, { seed: index })]);
  const book = layout(pages);
  assert.equal(book.report.removed.pageNumbers, 16);
  assert.deepEqual(texts(book, "heading"), chapters);
  assert.ok(!book.blocks.some(block => block.type === "paragraph" && /\d|YOLLAR/.test(plain(block.runs))));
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

test("deep numbers, court titles and lines in the middle are headings at the size of the text", () => {
  const book = layout([[text("2 Yöntem", 50, 60, { size: 16, bold: true }), ...paragraph(85, 4), text("2.1 Veri", 50, 150, { size: 13, bold: true }), ...paragraph(170, 4), text("2.1.1 Kaynaklar", 50, 235, { bold: true }), ...paragraph(255, 4),
    text("2.1.1.1 Arşiv belgeleri", 50, 320, { italic: true }), ...paragraph(334, 4), text("2.1.1.2 Görüşmeler", 50, 398, { italic: true }), ...paragraph(412, 4)]]);
  assert.deepEqual(of(book, "heading").map(block => block.level), [1, 2, 3, 4, 4]);
  const middle = (content, base, options) => text(content, 175 - content.length * 2.5, base, options);
  const court = layout([[middle("T.C.", 60, { bold: true }), middle("ANKARA", 73, { bold: true }), middle("12. ASLİYE HUKUK MAHKEMESİ", 86, { bold: true }), ...paragraph(120, 5), middle("GEREKÇELİ KARAR", 200, { bold: true }), ...paragraph(225, 5), text("DELİLLER:", 50, 305, { bold: true }), ...paragraph(328, 5)]]);
  assert.deepEqual(texts(court, "heading"), ["T.C. ANKARA 12. ASLİYE HUKUK MAHKEMESİ", "GEREKÇELİ KARAR", "DELİLLER:"]);
});

test("titles of note boxes, terms, options and bold sentences are no headings", () => {
  const boxed = [rectangle([45, 126, 305, 190], { stroke: "#555555" }), text("Yedek almadan önce", 52, 140, { bold: true }), ...paragraph(156, 3, { x: 52, letters: 49 })];
  const terms = ["Dosya adı", "Boyut", "--sessiz"].flatMap((term, index) => [text(term, 50, 225 + index * 45, { bold: true }), ...paragraph(238 + index * 45, 2, { x: 75, letters: 45, seed: index })]);
  const book = layout([[...paragraph(60, 4), ...boxed, ...terms, text("Bu işlem geri alınamaz ve bütün kayıtlar kalıcı", 50, 385, { bold: true, width: 250 }), text("olarak silinir, buna göre karar verin", 50, 397, { bold: true }), ...paragraph(425, 4),
    text("Uyarı", 50, 495, { bold: true }), ...paragraph(515, 4)]]);
  assert.deepEqual(texts(book, "heading"), []);
});

test("names below the title are lines in the middle, not headings", () => {
  const middle = (content, base, options = {}) => text(content, 175 - content.length * (options.size || 10) / 4, base, options);
  const book = layout([[middle("Bir Veri Tabanı", 60, { size: 16, bold: true }), middle("Ayşe Yılmaz", 90, { size: 12 }), middle("Mehmet Demir", 104, { size: 12 }), middle("Örnek Yazılım", 118, { size: 12, italic: true }), middle("Özet", 145, { size: 12, bold: true }), ...paragraph(165, 8)], paragraph(60, 20)]);
  assert.deepEqual(texts(book, "heading"), ["Bir Veri Tabanı", "Özet"]);
  assert.deepEqual(of(book, "paragraph").slice(0, 3).map(block => [plain(block.runs), block.align]), [["Ayşe Yılmaz", "center"], ["Mehmet Demir", "center"], ["Örnek Yazılım", "center"]]);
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

test("a second paragraph in an item does not start the list again", () => {
  const item = (number, base) => [text(`${number}.`, 55, base), ...paragraph(base, 2, { x: 70, letters: 46, seed: number })];
  const book = layout([[...paragraph(60, 4), ...item(1, 125), ...paragraph(155, 2, { x: 70, letters: 46, seed: 9 }), ...item(2, 186), ...item(3, 216), ...paragraph(250, 4)]]);
  assert.deepEqual(of(book, "list").map(list => list.items.length), [3]);
  assert.match(plain(of(book, "list")[0].items[0].runs), /\.\n/);
});

test("rows of numbers in program text are no contents", () => {
  const rows = [[10, 1], [10, 2], [10, 3], [5, 4], [5, 5]].map(([a, b], index) => [text(String(a), 60, 140 + index * 11, { mono: true, size: 9 }), text(String(b), 120, 140 + index * 11, { mono: true, size: 9 })]).flat();
  const book = layout([[...paragraph(60, 5), ...rows, ...paragraph(220, 5)]]);
  assert.equal(of(book, "code")[0].lines.length, 5);
  assert.equal(book.report.words.removed, 0);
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

test("a large first letter that is a word of its own stays one", () => {
  const cap = (letter, rest) => plain(layout([[text(letter, 50, 82, { size: 40, width: 24 }), text(`${rest} road goes on over the hills`, 78, 60, { width: 222 }), text("and nobody knows where it ends", 78, 72, { width: 222 }), ...paragraph(84, 3),
    text("It was a long way and a long night, she said about it.", 50, 160), ...paragraph(190, 5)]], { language: "en" }).blocks[0].runs);
  startsWith(cap("A", "long"), "A long road");
  startsWith(cap("A", "bout"), "About road");
});

test("an ornament between paragraphs is a break", () => {
  const book = layout([[...paragraph(60, 5), text("* * *", 162, 145), ...paragraph(175, 5)]]);
  assert.equal(kinds(book), "paragraph break paragraph");
});

// --- Lines through and under words ---

const struck = (content, x, base) => line(x, base - 2.5, x + content.length * 5, base - 2.5);
const marked = (book, name) => book.blocks.flatMap(block => [block.runs, ...(block.items || []).map(item => item.runs), ...(block.rows || []).flat().map(cell => cell.runs)]).flatMap(runs => runs || []).filter(run => run[name]).map(run => run.text.trim());

test("a line through words is kept as struck out, a line below as underlined, for those words only", () => {
  const book = layout([[text("Madde 5 aynen geçerlidir ve kalır.", 50, 60), struck("aynen", 90, 60), line(120, 61.3, 169.5, 61.3), ...paragraph(100, 6)]]);
  assert.deepEqual(marked(book, "strike"), ["aynen"]);
  assert.deepEqual(marked(book, "underline"), ["geçerlidir"]);
  const bar = layout([[text("Madde 5 aynen geçerlidir ve kalır.", 50, 60), rectangle([90, 57, 115, 57.8], { fill: "#000000" }), ...paragraph(100, 6)]]);
  assert.deepEqual(marked(bar, "strike"), ["aynen"]);
});

test("struck out words are kept over a line end, in lists and in tables", () => {
  const lines = paragraph(60, 3, { last: 0.6 });
  const two = layout([[...lines, line(200, 57.5, 300, 57.5), line(50, 69.5, 120, 69.5)]]);
  assert.equal(marked(two, "strike").length, 1);
  const list = layout([[...paragraph(60, 4), text("• Birinci madde", 60, 125), struck("Birinci", 70, 125), text("• İkinci madde", 60, 138)]]);
  assert.deepEqual(marked(list, "strike"), ["Birinci"]);
  const table = layout([[...paragraph(60, 4), ...grid([50, 120, 200, 300], [120, 136, 152, 168, 184]), ...cells(data, [50, 120, 200], 120, 16), struck("2022", 54, 164), ...paragraph(220, 4)]]);
  assert.deepEqual(marked(table, "strike"), ["2022"]);
  assert.deepEqual(marked(table, "underline"), []);
});

test("table lines, note rules, fraction bars, form lines and links are neither struck nor underlined", () => {
  const nothing = book => assert.deepEqual([marked(book, "strike"), marked(book, "underline"), book.report.uncertain.filter(entry => entry.kind === "strike")], [[], [], []]);
  nothing(layout([[...paragraph(60, 4), ...grid([50, 120, 200, 300], [120, 136, 152, 168, 184]), ...cells(data, [50, 120, 200], 120, 16), ...paragraph(220, 4)]]));
  nothing(layout([[...paragraph(60, 5), line(50, 118, 130, 118), sup("1", 50, 132), text("Bir not.", 55, 132, { size: 8 })]]));
  nothing(layout([[...paragraph(60, 4), text("Oran", 50, 130), text("1", 75, 126, { size: 7 }), line(74.5, 127.5, 79, 127.5), text("4", 75, 133.5, { size: 7 }), text("olur ve kalır.", 84, 130), ...paragraph(160, 4)]]));
  nothing(layout([[...paragraph(60, 4), text("Adı:", 50, 130), line(75, 131, 180, 131), ...paragraph(160, 4)]]));
  nothing(layout([{ items: [text("Bkz. ornek.com adresi", 50, 60), line(75, 61.3, 120, 61.3), ...paragraph(100, 4)], links: [{ box: [75, 50, 120, 63], url: "https://ornek.com/", page: null, y: null }] }]));
});

test("a line that only grazes words is reported and not guessed", () => {
  const book = layout([[text("Madde 5 aynen geçerlidir ve kalır.", 50, 60), line(75, 57.5, 122, 57.5), ...paragraph(100, 6)]]);
  assert.deepEqual(marked(book, "strike"), []);
  assert.deepEqual(book.report.uncertain.map(entry => entry.kind), ["strike"]);
});

// --- Pictures in lines, blocks beside each other ---

test("small pictures and painted keys do not cut a sentence", () => {
  const sentence = [text("Kaydetmek için önce", 50, 84, { width: 100 }), curve([153, 75, 163, 85]), text("simgesine basın ve sonra", 166, 84, { width: 134 }), text("gelen soruya olumlu yanıt verin.", 50, 98)];
  const book = layout([[...paragraph(60, 2, { open: true }), ...sentence.map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() }), ...paragraph(130, 5)]]);
  assert.equal(of(book, "paragraph").length, 2);
  const key = layout([[text("Şimdi", 50, 60), rectangle([80, 50, 104, 63], { stroke: "#444444" }), text("Ctrl", 82, 60), text("tuşuna basılı tutup bekleyin.", 108, 60), ...paragraph(100, 5)]]);
  assert.equal(plain(key.blocks[0].runs), "Şimdi Ctrl tuşuna basılı tutup bekleyin.");
  assert.equal(of(key, "drawing").length, 0);
});

test("signatures beside each other are read one after the other, labels with values across", () => {
  const middle = (content, x, base) => text(content, x - content.length * 2.5, base);
  const book = layout([[...paragraph(60, 5), ...[["Başkan 34567", "Mehmet Öz", "e-imzalıdır"], ["Üye 45678", "Fatma Demirtaş", "e-imzalıdır"], ["Üye 98765", "Ali Can", "e-imzalıdır"]].flatMap((block, column) => block.map((content, row) => middle(content, 90 + column * 100, 160 + row * 13)))]]);
  assert.deepEqual(texts(book, "paragraph").slice(1), ["Başkan 34567", "Mehmet Öz", "e-imzalıdır", "Üye 45678", "Fatma Demirtaş", "e-imzalıdır", "Üye 98765", "Ali Can", "e-imzalıdır"]);
  const sides = layout([[...paragraph(60, 5), ...["KİRAYA VEREN", "Ayşe Yılmaz", "İmza"].map((content, row) => text(content, 50, 160 + row * 13)), ...["KİRACI", "Mehmet Demir", "İmza"].map((content, row) => text(content, 230, 160 + row * 13))]]);
  assert.deepEqual(texts(sides, "paragraph").slice(1), ["KİRAYA VEREN", "Ayşe Yılmaz", "İmza", "KİRACI", "Mehmet Demir", "İmza"]);
  const labels = layout([[...paragraph(60, 5), ...[["DAVACI", ": Ahmet Yılmaz"], ["VEKİLİ", ": Av. Zeynep Kaya"], ["DAVALI", ": Mehmet Öz"]].flatMap(([label, value], row) => [text(label, 50, 160 + row * 13, { bold: true }), text(value, 120, 160 + row * 13)])]]);
  assert.deepEqual(texts(labels, "paragraph").slice(1), ["DAVACI : Ahmet Yılmaz", "VEKİLİ : Av. Zeynep Kaya", "DAVALI : Mehmet Öz"]);
});

test("rows of a label, a colon and a value stay apart, a wrapped value stays with its row", () => {
  const row = (label, value, base, width) => [text(label, 50, base, { bold: true }), text(`: ${value}`, 110, base, { width })];
  const book = layout([[...paragraph(60, 4), ...row("DAVACI", "AYŞE ÖRNEK - Deneme Sok. No:1 İSTANBUL", 125, 190), ...row("VEKİLİ", "Av. ALİ DENEME", 138),
    ...row("DAVALI", "MEHMET ÖRNEK - Uzun Mah. Deneme Cad.", 151, 190), text("Kadıköy/İSTANBUL", 115, 163), ...row("KONU", "Alacak", 176), ...paragraph(210, 5)]]);
  assert.deepEqual(texts(book, "paragraph").slice(1, 5), ["DAVACI : AYŞE ÖRNEK - Deneme Sok. No:1 İSTANBUL", "VEKİLİ : Av. ALİ DENEME", "DAVALI : MEHMET ÖRNEK - Uzun Mah. Deneme Cad. Kadıköy/İSTANBUL", "KONU : Alacak"]);
});

test("colons in running text do not cut it", () => {
  const lines = ["Üç şey gerekir ve bunların ilki şudur: sabır ile", "zaman: ikisi de az bulunur ve kolay harcanır, ama", "emek: o her yerde vardır diye anlatırdı ustamız ve", "sonra susardı."];
  const book = layout([[...lines.map((content, index) => text(content, 50, 60 + index * 12, index < 3 ? { width: 250 } : {})), ...paragraph(130, 5)]]);
  assert.equal(texts(book, "paragraph")[0], lines.join(" "));
  // The colons stand below each other by chance, without a gap that sets a label apart.
  const chance = ["Kural: önce dinle ve sonra konuş dedi yaşlı usta,", "ancak: kimse onu duymadı çünkü herkes kendi sesini", "arar: böyle gelmiş böyle gider bu işler diye", "ekledi."];
  const second = layout([[...chance.map((content, index) => text(content, 50, 60 + index * 12, index < 3 ? { width: 250 } : {})), ...paragraph(130, 5)]]);
  assert.equal(texts(second, "paragraph")[0], chance.join(" "));
});

test("a remark in small type below a table does not cut the paragraph around both", () => {
  const book = layout([paragraph(60, 6, { open: true }), [...grid([50, 120, 200, 300], [50, 66, 82, 98, 114]), ...cells(data, [50, 120, 200], 50, 16), text("Kaynak: ölçümler", 50, 126, { size: 8 }),
    ...paragraph(150, 5, { seed: 4 }).map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() }), ...paragraph(230, 5)]]);
  assert.equal(kinds(book), "paragraph table paragraph paragraph");
});

// --- Scans and other pages ---

test("a scan with recognized text gives the text and leaves out the photo", () => {
  const book = layout([[image("tarama.png", [0, 0, 400, 600]), ...paragraph(60, 10).map(item => ({ ...item, invisible: true }))]]);
  assert.equal(kinds(book), "paragraph");
  assert.equal(book.report.uncertain[0].kind, "ocr");
  assert.equal(book.report.images.missing.length, 0);
});

test("a table that falls apart in a scan is reported", () => {
  const word = (content, x, base) => ({ ...text(content, x, base), invisible: true });
  const rows = [["Ürün", "Fiyat", "Not"], ["Uzun adlı", "12,50", "kısa bir"], ["ürün", "", "açıklama"], ["İkinci", "8,00", "yok"], ["Üçüncü", "9,00", "Var"]];
  const items = rows.flatMap((row, index) => row.map((content, column) => content && word(content, 50 + column * 90, 200 + index * 14 + (index === 2 ? -2 : 0))).filter(Boolean));
  const book = layout([[image("t.png", [0, 0, 400, 600]), ...paragraph(60, 6).map(item => ({ ...item, invisible: true })), ...items]]);
  assert.ok(book.report.uncertain.some(entry => entry.kind === "table") || of(book, "table").length === 1);
  const prose = layout([[image("t.png", [0, 0, 400, 600]), ...paragraph(60, 30).map(item => ({ ...item, invisible: true }))]]);
  assert.ok(!prose.report.uncertain.some(entry => entry.kind === "table"));
});

test("a chart that goes on on the next page is reported", () => {
  const part = (box, from, to) => ({ type: "path", box, fill: null, stroke: "#000000", width: 0.5, mark: null, svg: `<path d="M${from} ${box[1]}L${to} ${box[3]}L${from} ${box[3]}" fill="none" stroke="#000000"/>` });
  const left = [part([200, 100, 360, 200], 200, 500), part([200, 110, 360, 180], 200, 480), curve([210, 120, 230, 150]), curve([250, 120, 270, 150])];
  const right = [part([40, 100, 180, 200], -120, 180), part([40, 110, 160, 180], -120, 160), curve([60, 120, 80, 150]), curve([100, 120, 120, 150])];
  const pages = kind => layout([left, right]).report.uncertain.filter(entry => entry.kind === kind).map(entry => entry.page);
  assert.deepEqual(pages("drawing"), [1, 2]);
  assert.deepEqual(layout([[curve([60, 120, 80, 150])], [curve([60, 120, 80, 150])]]).report.uncertain, []);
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

test("one paragraph over very many pages is joined without the time growing out of hand", () => {
  const pages = Array.from({ length: 160 }, (_, page) => paragraph(60, 42, { open: true, seed: page * 7 }).map((item, index) => index ? item : { ...item, text: item.text.toLowerCase() }));
  const start = performance.now();
  const book = layout(pages);
  // About a second on a slow machine; work that grows with the paragraph took over twenty.
  assert.ok(performance.now() - start < 8000);
  assert.equal(kinds(book), "paragraph");
  assert.equal(book.blocks[0].runs.length, 1);
  assert.equal(plain(book.blocks[0].runs), pages.flat().map(item => item.text.trim()).join(" "));
  assert.equal(book.report.words.missing.length, 0);
});

test("an empty document and empty pages do no harm", () => {
  assert.deepEqual(buildBook(makeModel([])).blocks, []);
  assert.equal(kinds(layout([[], paragraph(60, 5), []])), "paragraph");
});
