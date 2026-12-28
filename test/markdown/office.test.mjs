// What a printed page would not show has to be in the Markdown, and nothing may get lost unseen.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { register } from "../../tools/office/reamkit.mjs";
import { box, cell, docx, p, pptx, r, row, value, xlsx } from "./files.mjs";

register();
const { officeToMarkdown } = await import("../../src/markdown/office.js");

const convert = (bytes, kind, options = {}) => officeToMarkdown(bytes, { kind, name: `belge.${kind}`, folder: "belge-resimler", ...options });
// The text below the lines that name the source.
const body = ({ markdown }) => markdown.replace(/^---\n[^]*?\n---\n\n/, "").trimEnd();
const cases = kind => readdirSync(new URL(`../${kind}/cases/`, import.meta.url)).map(name => [name, new Uint8Array(readFileSync(new URL(`../${kind}/cases/${name}`, import.meta.url)))]);

for (const kind of ["word", "excel", "powerpoint"]) {
  for (const [name, bytes] of cases(kind)) {
    test(`every text of ${name} is placed`, () => assert.deepEqual(convert(bytes, kind).missing, []));
  }
}

// --- Word ---

test("footnotes, comments and their marks", () => {
  const bytes = docx(p(`${r("Cümle")}<w:r><w:footnoteReference w:id="2"/></w:r>${r(" devam")}<w:r><w:commentReference w:id="0"/></w:r>`), { others: {
    footnotes: `<w:footnote w:type="separator" w:id="0">${p("")}</w:footnote><w:footnote w:id="2">${p(r("Dipnot metni"))}</w:footnote>`,
    comments: `<w:comment w:id="0" w:author="Ayşe" w:date="2026-03-07T10:00:00Z">${p(r("Bunu kontrol et"))}</w:comment>`,
  } });
  assert.equal(body(convert(bytes, "word")), "Cümle[^1] devam[^yorum1]\n\n[^1]: Dipnot metni\n\n[^yorum1]: Yorum (Ayşe, 2026-03-07): Bunu kontrol et");
  const without = convert(bytes, "word", { extras: false });
  assert.doesNotMatch(without.markdown, /kontrol et|yorum1/u);
  assert.match(without.warnings.join(), /1 yorum eklenmedi/u);
});

test("hidden and deleted text is marked, or left out and reported", () => {
  const bytes = docx(p(`${r("Açık ")}${r("saklı", "<w:vanish/>")}<w:ins w:id="1" w:author="a">${r(" yeni")}</w:ins><w:del w:id="2" w:author="a"><w:r><w:delText>eski fiyat</w:delText></w:r></w:del>`));
  const all = convert(bytes, "word");
  assert.match(body(all), /^Açık \[gizli: saklı\] yeni\n\n## Silinmiş metin[^]*- ~~eski fiyat~~$/u);
  const less = convert(bytes, "word", { extras: false });
  assert.equal(body(less), "Açık yeni");
  assert.deepEqual(less.missing, []);
  assert.match(less.warnings.join(), /gizli yazılar eklenmedi/u);
});

test("head and foot of the page stand once at the end", () => {
  const bytes = docx(p(r("Metin")), { others: { header1: p(r("Gizlilik: Yüksek")), footer1: p(r("Sayfa altı")) },
    section: '<w:headerReference w:type="default" r:id="xheader1"/><w:footerReference w:type="default" r:id="xfooter1"/>' });
  assert.equal(body(convert(bytes, "word")), "Metin\n\n## Üstbilgi ve altbilgi\n\n- Gizlilik: Yüksek\n- Sayfa altı");
});

test("formulas become LaTeX", () => {
  const run = text => `<m:r><m:t>${text}</m:t></m:r>`;
  const bytes = docx(p(`${r("Oran: ")}<m:oMath><m:f><m:num>${run("a")}</m:num><m:den><m:sSup><m:e>${run("b")}</m:e><m:sup>${run("2")}</m:sup></m:sSup></m:den></m:f></m:oMath>`));
  assert.equal(body(convert(bytes, "word")), "Oran: $\\frac{a}{{b}^{2}}$");
});

test("merged cells keep their place, a bar in a cell does not cut it, text boxes are read", () => {
  const c = (text, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${p(r(text))}</w:tc>`;
  const bytes = docx(`<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${c("Başlık", '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${c("Yan", '<w:vMerge w:val="restart"/>')}${c("1 &lt; 2")}</w:tr><w:tr>${c("", "<w:vMerge/>")}${c("3")}</w:tr></w:tbl>
    <w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${c("Ad")}${c("Değer")}</w:tr><w:tr>${c("a|b")}${c("4")}</w:tr></w:tbl>
    ${p('<w:r><w:pict><v:shape style="width:100pt;height:40pt"><v:textbox><w:txbxContent><w:p><w:r><w:t>Kutudaki yazı</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>')}`);
  assert.equal(body(convert(bytes, "word")), `<table>
<tr><th colspan="2">Başlık</th></tr>
<tr><td rowspan="2">Yan</td><td>1 &lt; 2</td></tr>
<tr><td>3</td></tr>
</table>

| Ad | Değer |
| --- | --- |
| a\\|b | 4 |

Kutudaki yazı`);
});

test("links stay, and signs of Markdown in the text do not work", () => {
  const bytes = docx(`${p(`${r("Bak: ")}<w:hyperlink r:id="l1">${r("site")}</w:hyperlink>`)}${p(r("# değil *yıldız* a_b_c 5 &lt; 6"))}`, { links: [["l1", "https://ornek.test/a (1)"]] });
  assert.equal(body(convert(bytes, "word")), "Bak: [site](<https://ornek.test/a%20(1)>)\n\n\\# değil \\*yıldız\\* a_b_c 5 < 6");
});

// --- Excel ---

const sales = () => xlsx([{
  name: "Satış",
  before: '<cols><col min="4" max="4" width="9" hidden="1"/></cols>',
  rows: [
    row(1, cell("A1", "Yıllık rapor")),
    row(3, cell("A3", "Ürün") + cell("B3", "Adet") + cell("C3", "Tutar") + cell("D3", "Maliyet")),
    row(4, cell("A4", "00123") + value("B4", 2) + value("C4", 2469.13578, { style: 1, formula: "<f>B4*$F$1</f>" }) + value("D4", 7)),
    row(5, cell("A5", "Elma") + value("B5", 3) + value("C5", 3703.5, { style: 1, formula: "<f>B5*$F$1</f>" }) + value("D5", 8)),
    row(6, cell("A6", "Saklı satır") + value("B6", 1) + value("C6", 1234, { style: 1 }), ' hidden="1"'),
  ].join(""),
}, { name: "Depo", state: "hidden", rows: row(1, cell("A1", "GİZLİ SAYFA") + cell("B1", "x")) }], {
  formats: ["#,##0.00"], names: '<definedName name="KDV">Satış!$F$1</definedName>',
  comments: "<authors><author>Ayşe</author></authors><commentList><comment ref=\"B4\" authorId=\"0\"><text><t>Sayım bekleniyor</t></text></comment></commentList>",
});

test("a sheet with its title, hidden places, formulas, notes and names", () => {
  const result = convert(sales(), "excel");
  assert.equal(body(result), `## Sayfa: Satış

Excel’de gizli satırlar: 6

Excel’de gizli sütunlar: D

Yıllık rapor

*Hücreler A3:D6*

| Ürün | Adet | Tutar | Maliyet |
| --- | --- | --- | --- |
| 00123 | 2 | 2.469,14 | 7 |
| Elma | 3 | 3.703,50 | 8 |
| Saklı satır | 1 | 1.234,00 |  |

### Formüller

- C4:C5: \`=B4*$F$1\` (ilk hücredeki hali, diğerlerinde aynı kalıp)

### Hücre notları

- B4 (Ayşe): Sayım bekleniyor

## Sayfa: Depo (gizli)

*Hücreler A1:B1*

| A | B |
| --- | --- |
| GİZLİ SAYFA | x |

## Tanımlı adlar

- KDV: \`Satış!$F$1\``);
  assert.match(result.warnings.join(), /1 sayı Excel’de göründüğü gibi yuvarlanmış/u);
});

test("without the extras hidden places are left out and named", () => {
  const result = convert(sales(), "excel", { extras: false });
  assert.doesNotMatch(result.markdown, /Saklı|GİZLİ|Maliyet|Formüller|Sayım|KDV/u);
  assert.match(result.warnings.join("\n"), /1 gizli sayfa eklenmedi[^]*2 gizli satır veya sütun/u);
});

test("rounded numbers can show their full value", () => {
  assert.match(convert(sales(), "excel", { exact: true }).markdown, /\| 2\.469,14 \[2\.469,13578\] \|[^]*\| 3\.703,50 \|/u);
});

test("a date with the month first says which day it is", () => {
  const { markdown } = convert(xlsx([{ name: "T", rows: row(1, cell("A1", "Tarih") + value("B1", 46088, { style: 1 }) + value("C1", 46088, { style: 2 })) }], { formats: ["m/d/yyyy", "dd/mm/yyyy"] }), "excel");
  assert.match(markdown, /3\.7\.2026 \(2026-03-07\) \| 07\.03\.2026 \|/u);
});

test("long tables repeat their head, and merged cells in them repeat their value", () => {
  const rows = [row(1, cell("A1", "Bölge") + cell("B1", "Kod")), ...Array.from({ length: 400 }, (_, index) => row(index + 2, (index % 4 ? "" : cell(`A${index + 2}`, `B${index / 4}`)) + value(`B${index + 2}`, index)))].join("");
  const merges = Array.from({ length: 100 }, (_, index) => `<mergeCell ref="A${index * 4 + 2}:A${index * 4 + 5}"/>`).join("");
  const text = body(convert(xlsx([{ name: "Uzun", rows, after: `<mergeCells count="100">${merges}</mergeCells>` }]), "excel"));
  assert.equal(text.match(/\| Bölge \| Kod \|/gu).length, 4);
  assert.match(text, /\*Satır 102–201\*/u);
  assert.match(text, /\| B99 \| 399 \|/u);
});

// --- PowerPoint ---

test("slides with notes, comments, hidden slides and the text of SmartArt", () => {
  const bytes = pptx([
    { shapes: box(2, "Gündem", { kind: "title" }) + box(3, "Birinci konu\nİkinci konu"), notes: box(2, "Burada yavaşla", { kind: "body" }) + box(3, "1", { kind: "sldNum" }), comments: '<p:cm authorId="0" idx="1"><p:pos x="0" y="0"/><p:text>Rakamı doğrula</p:text></p:cm>' },
    { shapes: box(2, "Yedek", { kind: "title" }), hidden: true },
    { shapes: box(2, "Süreç", { kind: "title" }), diagram: "<dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>Başvuru aşaması</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst>" },
  ]);
  const result = convert(bytes, "powerpoint");
  assert.equal(body(result), `## Slayt 1: Gündem

Birinci konu

İkinci konu

### Konuşmacı notları

Burada yavaşla

### Yorumlar

- Rakamı doğrula

## Slayt 2: Yedek (gizli)

## Slayt 3: Süreç

## Yeri belirlenemeyen metin

- Başvuru aşaması`);
  assert.deepEqual(result.missing, ["Başvuru aşaması"]);
  const less = convert(bytes, "powerpoint", { extras: false });
  assert.doesNotMatch(less.markdown, /Yedek|yavaşla|doğrula/u);
  assert.match(less.markdown, /## Slayt 3: Süreç/u);
  assert.match(less.warnings.join("\n"), /1 gizli slayt[^]*1 slaydın konuşmacı notu/u);
});

test("charts become tables and pictures become files", () => {
  const [, chart] = cases("powerpoint").find(([name]) => name.startsWith("3-"));
  assert.match(convert(chart, "powerpoint").markdown, /\*\*Sütun grafik\*\*\n\n\| {2}\| Gelir \| Gider \|[^]*\| Şubat \| 18,2 \| 11 \|/u);
  const [, picture] = cases("word").find(([name]) => name.startsWith("2-"));
  const { markdown, files } = convert(picture, "word");
  assert.match(markdown, /!\[\]\(belge-resimler\/1\.png\)/u);
  assert.deepEqual([...files.keys()], ["belge-resimler/1.png"]);
  assert.match(convert(picture, "word", { folder: null }).markdown, /\n\[Resim\]\n/u);
});
