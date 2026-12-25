// Converts the presentations of cases/ and compares their slides with LibreOffice's own export
// (tools/office/make_powerpoint_cases.py writes both).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { decodePDFRawStream, PDFDocument, PDFRawStream } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { register } from "../../tools/office/reamkit.mjs";

// Must run before the converter loads reamkit.
register();
const { convertPowerPoint, inspectPowerPoint } = await import("../../src/powerpoint/convert.js");
const { convertExcel } = await import("../../src/excel/convert.js");
const { fallbackFamily } = await import("../../src/office/fonts.js");
const { OfficeError } = await import("../../src/office/shared.js");

const read = path => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("reference.json", import.meta.url), "utf8"));

async function loadFont(family, face) {
  const name = family === fallbackFamily ? "PDFBrenntYedek" : family.replaceAll(" ", "");
  const folder = /Sans|Serif/u.test(name) ? "udf-fonts" : "office-fonts";
  return read(`../../src/${folder}/${name}-${face[0].toUpperCase()}${face.slice(1)}.ttf`);
}

async function convert(bytes) {
  const result = await convertPowerPoint(bytes, { loadFont });
  const task = getDocument({ data: result.bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const { width, height } = page.getViewport({ scale: 1 });
    const links = (await page.getAnnotations()).filter(({ subtype }) => subtype === "Link").map(({ url }) => url);
    pages.push({ width: Math.round(width), height: Math.round(height), text: items.map(({ str }) => str).join(""), links });
  }
  await task.destroy();
  return { ...result, pages };
}

const letters = text => [...text.replace(/[^\p{L}\p{N}₺]/gu, "")].sort().join("");

// The same presentation with one part changed.
function changed(name, path, change) {
  const parts = unzipSync(read(`cases/${name}`));
  parts[path] = strToU8(change(strFromU8(parts[path])));
  return zipSync(parts);
}

before(() => {
  globalThis.fetch = url => { throw new Error(`Nothing may be fetched, but this was: ${url}`); };
});

for (const [name, slides] of Object.entries(reference)) {
  test(`${name}: the slides LibreOffice shows`, async () => {
    const { pageCount, pages, warnings } = await convert(read(`cases/${name}`));
    assert.equal(pageCount, slides.length);
    pages.forEach((page, index) => {
      assert.deepEqual([page.width, page.height], [slides[index].width, slides[index].height]);
      assert.equal(letters(page.text), letters(slides[index].text), `slide ${index + 1}`);
    });
    assert.ok(!warnings.some(warning => /kutu olarak|birebir aktarılamadı/u.test(warning)), warnings.join("\n"));
  });
}

test("hidden slides and speaker notes stay out, and the result names the slides", async () => {
  const { pages, warnings } = await convert(read("cases/1-temel.pptx"));
  assert.doesNotMatch(pages.map(({ text }) => text).join(""), /GIZLISLAYT|KONUSMACINOTU/u);
  assert.ok(warnings.includes("1 gizli slayt PDF’ye eklenmedi."));
});

test("slide numbers count from the number the presentation starts with", async () => {
  const bytes = changed("4-dortuc.pptx", "ppt/presentation.xml", xml => xml.replace("<p:presentation ", '<p:presentation firstSlideNum="7" '));
  const { pages: [slide] } = await convert(bytes);
  assert.match(slide.text, /7/u);
  assert.doesNotMatch(slide.text, /#/u);
});

test("links work and take the colour of the theme", async () => {
  const linkBlue = /(^|\s)0 0 1 rg/mu;
  const { pages: [slide], bytes } = await convert(read("cases/4-dortuc.pptx"));
  assert.ok(slide.links.some(url => url.startsWith("https://example.com")));
  const pdf = await PDFDocument.load(bytes);
  const streams = pdf.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFRawStream).map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
  assert.ok(streams.some(text => linkBlue.test(text)));
});

test("charts write numbers the Turkish way, also after a workbook in English", async () => {
  await convertExcel(read("../excel/cases/1-fatura.xlsx"), { loadFont, numbers: "en" });
  const { pages } = await convert(read("cases/3-tablo-grafik.pptx"));
  assert.match(pages[1].text, /12,5/u);
  assert.match(pages[1].text, /30,0%/u);
});

test("a presentation without a visible slide and other files are refused", () => {
  const hide = xml => xml.replace("<p:sld ", '<p:sld show="0" ');
  assert.throws(() => inspectPowerPoint(changed("4-dortuc.pptx", "ppt/slides/slide1.xml", hide)), error => error instanceof OfficeError && /gizli/u.test(error.message));
  assert.throws(() => inspectPowerPoint(new TextEncoder().encode("metin")), OfficeError);
});
