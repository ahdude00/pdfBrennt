// Converts the workbooks of cases/ and compares their text with LibreOffice's own export
// (tools/office/make_excel_cases.py writes both).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { register } from "../../tools/office/reamkit.mjs";

// Must run before the converter loads reamkit.
register();
const { convertExcel, inspectExcel } = await import("../../src/excel/convert.js");
const { formatNumberParts, setNumberLocale } = await import("../../src/excel/number-format.js");
const { fallbackFamily } = await import("../../src/office/fonts.js");
const { OfficeError } = await import("../../src/office/shared.js");

const read = path => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("reference.json", import.meta.url), "utf8"));

async function loadFont(family, face) {
  const name = family === fallbackFamily ? "PDFBrenntYedek" : family.replaceAll(" ", "");
  const folder = /Sans|Serif/u.test(name) ? "udf-fonts" : "office-fonts";
  return read(`../../src/${folder}/${name}-${face[0].toUpperCase()}${face.slice(1)}.ttf`);
}

async function convert(name, options = {}) {
  const result = await convertExcel(read(`cases/${name}`), { loadFont, fileName: name, ...options });
  const task = getDocument({ data: result.bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ items, text: items.map(({ str }) => str).join(" ").replace(/\s+/gu, " "), landscape: width > height });
  }
  await task.destroy();
  return { ...result, pages, text: pages.map(({ text }) => text).join(" ") };
}

const letters = text => [...text.replace(/[^\p{L}\p{N}₺]/gu, "")].sort().join("");

before(() => {
  globalThis.fetch = url => { throw new Error(`Nothing may be fetched, but this was: ${url}`); };
});

const pageCounts = { "1-fatura.xlsx": 1, "2-liste.xlsx": 6, "3-genis.xlsx": 3, "4-grafik.xlsx": 4, "5-bicim.xlsx": 2 };
for (const [name, words] of Object.entries(reference)) {
  test(`${name}: the text LibreOffice shows, with English numbers`, async () => {
    const { pageCount, pages, text, warnings } = await convert(name, { numbers: "en" });
    assert.equal(pageCount, pageCounts[name]);
    assert.equal(pages.length, pageCount);
    assert.equal(letters(text), letters(words.join("")));
    assert.ok(!warnings.some(warning => /kutu olarak|birebir aktarılamadı|çok büyük|kayıtlı değil/u.test(warning)), warnings.join("\n"));
  });
}

test("numbers, amounts and dates are written the Turkish way", async () => {
  const invoice = await convert("1-fatura.xlsx");
  assert.match(invoice.text, /19\.809,07 ?₺/u);
  assert.doesNotMatch(invoice.text, /19,809\.07/u);
  const formats = await convert("5-bicim.xlsx");
  for (const expected of ["1234,5678", "-1.234.567,89", "12,3%", "07 Mart 2026 Cumartesi", "7 Mart 2026", "1,23E+07"]) assert.ok(formats.text.includes(expected), expected);
});

test("number formats", () => {
  const show = (value, format, id = 200) => formatNumberParts(String(value), id, new Map(format ? [[id, format]] : [])).text;
  setNumberLocale("tr");
  assert.equal(show(46088, "", 14), "7.03.2026");
  assert.equal(show(46088, "dd/mm/yyyy"), "07.03.2026");
  assert.equal(show(46088, "[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy"), "7 Mart 2026 Cumartesi");
  assert.equal(show(46088, "[$-409]d mmmm yyyy"), "7 March 2026");
  assert.equal(show(46088.6, "h:mm AM/PM"), "2:24 ÖS");
  // Points and commas in literal text are not separators.
  assert.equal(show(1234.5, '#,##0.00" kg. net, brüt"'), "1.234,50 kg. net, brüt");
  assert.equal(show(1234.5, "#,##0.00\\ [$Rs.-420]"), "1.234,50 Rs.");
  assert.equal(show(0.5, "", 10), "50,00%");
  setNumberLocale("en");
  assert.equal(show(1234.5, "#,##0.00"), "1,234.50");
  assert.equal(show(46088, "[$-41F]d mmmm yyyy"), "7 Mart 2026");
  setNumberLocale("tr");
});

test("logical values, errors and turned text", async () => {
  const { text, pages, warnings } = await convert("6-degerler.xlsx");
  for (const expected of ["DOĞRU", "YANLIŞ", "#YOK", "#SAYI/0!"]) assert.ok(text.includes(expected), expected);
  const angle = word => {
    const { transform } = pages[0].items.find(({ str }) => str.includes(word));
    return Math.round(Math.atan2(transform[1], transform[0]) * 180 / Math.PI);
  };
  assert.equal(angle("YUKARI"), 90);
  assert.equal(angle("AŞAĞI"), -90);
  // Excel's own stacked text stays stacked.
  assert.ok(pages[0].items.some(({ str }) => str === "A") && !text.includes("ALT"));
  assert.ok(warnings.some(warning => warning.includes("kayıtlı değil")));
});

test("hidden sheets and rows stay out", async () => {
  assert.doesNotMatch((await convert("5-bicim.xlsx")).text, /GIZLISAYFA|Mantık/u);
});

test("columns can be put on one page", async () => {
  const wide = await convert("3-genis.xlsx", { layout: "fit" });
  assert.equal(wide.pageCount, 2);
  assert.deepEqual(wide.pages.map(({ landscape }) => landscape), [false, true]);
  const landscape = await convert("3-genis.xlsx", { layout: "fit-landscape" });
  assert.deepEqual(landscape.pages.map(page => page.landscape), [true, true]);
  for (const { text } of landscape.pages) assert.ok(text.includes("Şube") && text.includes("Toplam"));
});

test("a file that is not a workbook is refused", () => {
  assert.throws(() => inspectExcel(new TextEncoder().encode("metin")), OfficeError);
  assert.throws(() => inspectExcel(new Uint8Array()), OfficeError);
});
