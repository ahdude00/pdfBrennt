// What a page shows because of its document has to show in the output too: the values of form
// fields, and which layers are hidden.
import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFOperator, PDFString } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { editPdf, mergePdfs, splitPdf } from "../../src/pdf-engine.js";

const name = value => PDFName.of(value);
const asFile = bytes => new File([bytes], "belge.pdf", { type: "application/pdf" });

async function source(change, pageCount = 1) {
  const document = await PDFDocument.create();
  const pages = Array.from({ length: pageCount }, () => document.addPage([300, 200]));
  await change({ document, pages, context: document.context });
  return asFile(await document.save({ updateFieldAppearances: false }));
}

// The text drawn by the page itself, with its place. Text of form fields does not count.
async function drawnText(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    pages.push(items.filter(({ str }) => str.trim()).map(({ str, transform }) => ({ text: str, x: transform[4], y: transform[5] })));
  }
  await task.destroy();
  return pages;
}

const widgetCount = page => {
  const entries = page.node.lookup(name("Annots"));
  return entries instanceof PDFArray ? entries.asArray().length : 0;
};

const filledForm = () => source(({ document, pages }) => {
  pages.forEach((page, index) => {
    const field = document.getForm().createTextField(`ad${index}`);
    field.setText(`DEGER-${index + 1}`);
    field.addToPage(page, { x: 40, y: 80, width: 200, height: 30, borderWidth: 0 });
  });
}, 2);

test("merging and splitting draw filled form fields into their pages", async () => {
  const file = await filledForm();
  const merged = await mergePdfs([{ file, pages: null }, { file, pages: [2] }]);
  const pages = await drawnText(merged.bytes);
  assert.deepEqual(pages.map(items => items.map(({ text }) => text)), [["DEGER-1"], ["DEGER-2"], ["DEGER-2"]]);
  for (const [{ x, y }] of pages) assert.ok(x >= 40 && x < 60 && y >= 80 && y < 110, `${x}, ${y}`);
  assert.equal(widgetCount((await PDFDocument.load(merged.bytes)).getPage(0)), 0);
  assert.match(merged.warnings.join(), /Form alanları sayfanın parçası oldu/u);

  const { bytes, warnings } = await splitPdf(file, [[1], [2]]);
  const parts = Object.values(unzipSync(bytes));
  assert.deepEqual(await Promise.all(parts.map(async part => (await drawnText(part))[0][0].text)), ["DEGER-1", "DEGER-2"]);
  assert.equal(warnings.length, 1);
});

test("fields of one page do not reach another page through shared resources", async () => {
  const file = await source(({ document, pages, context }) => {
    const shared = context.register(context.obj({ Font: {}, XObject: {} }));
    pages.forEach((page, index) => {
      const field = document.getForm().createTextField(`ad${index}`);
      field.addToPage(page, { width: 100, height: 20 });
      page.node.set(name("Resources"), shared);
    });
  }, 2);
  const document = await PDFDocument.load((await mergePdfs([{ file, pages: null }, { file, pages: null }])).bytes);
  for (const page of document.getPages()) assert.equal(page.node.Resources().lookup(name("XObject"), PDFDict).keys().length, 1);
});

// The appearance is ten times as large as the field, turned, and does not begin at zero.
test("the drawing of a field is fitted into its rectangle", async () => {
  const file = await source(({ pages, context }) => {
    const font = context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
    const drawing = context.register(context.stream("BT /F 100 Tf 100 100 Td (X) Tj ET", {
      Type: "XObject", Subtype: "Form", BBox: [100, 100, 1100, 300], Matrix: [0, 1, -1, 0, 0, 0], Resources: { Font: { F: font } },
    }));
    pages[0].node.set(name("Annots"), context.obj([context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", Rect: [70, 150, 50, 50], AP: { N: drawing } }))]));
  });
  const [[{ text, x, y }]] = await drawnText((await splitPdf(file, [[1]])).bytes);
  assert.equal(text, "X");
  assert.ok(Math.abs(x - 70) < 0.01 && Math.abs(y - 50) < 0.01, `${x}, ${y}`);
});

test("hidden fields stay unseen, and a value without a drawing is reported", async () => {
  const hidden = await source(({ document, pages }) => {
    const field = document.getForm().createTextField("ad");
    field.setText("GIZLI");
    field.addToPage(pages[0], { width: 100, height: 20 });
    field.acroField.getWidgets()[0].dict.set(name("F"), document.context.obj(2));
  });
  const result = await splitPdf(hidden, [[1]]);
  assert.deepEqual(await drawnText(result.bytes), [[]]);
  assert.deepEqual(result.warnings, []);

  const undrawn = await source(({ pages, context }) => {
    pages[0].node.set(name("Annots"), context.obj([context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", V: PDFString.of("DEGER"), Rect: [0, 0, 90, 20] }))]));
  });
  assert.match((await splitPdf(undrawn, [[1]])).warnings.join(), /çizilmemiş/u);
});

// One layer for each entry of `states`, each used on a page of its own. True is a shown layer.
const layered = (states, baseState) => source(({ document, pages, context }) => {
  const layers = states.map((_, index) => context.register(context.obj({ Type: "OCG", Name: PDFString.of(`KATMAN-${index + 1}`) })));
  const only = shown => layers.filter((_, index) => states[index] === shown);
  document.catalog.set(name("OCProperties"), context.obj({
    OCGs: layers, D: { ...(baseState ? { BaseState: baseState, ON: only(true) } : { OFF: only(false) }), Order: [PDFString.of("Grup"), layers] },
  }));
  pages.forEach((page, index) => {
    page.node.normalize();
    page.node.Resources().set(name("Properties"), context.obj({ MC0: layers[index] }));
    page.pushOperators(PDFOperator.of("BDC", [name("OC"), name("MC0")]), PDFOperator.of("EMC"));
  });
}, states.length);

// The names of the layers of a PDF and whether pdf.js shows them, by the pages that use them.
async function layersOf(bytes) {
  const document = await PDFDocument.load(bytes);
  const refs = document.getPages().map(page => page.node.Resources().lookup(name("Properties"), PDFDict).get(name("MC0")));
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const config = await (await task.promise).getOptionalContentConfig();
  const result = refs.map(ref => {
    const { name: label, visible } = config.getGroup(`${ref.objectNumber}R`);
    return `${label} ${visible}`;
  });
  await task.destroy();
  return result;
}

test("hidden layers stay hidden", async () => {
  const file = await layered([true, false]);
  const other = await layered([false, true], "OFF");
  const edited = await editPdf(file, [{ pageNumber: 2, rotation: 90 }, { pageNumber: 1, rotation: 0 }]);
  assert.deepEqual(await layersOf(edited.bytes), ["KATMAN-2 false", "KATMAN-1 true"]);
  const merged = await mergePdfs([{ file, pages: null }, { file: other, pages: null }]);
  assert.deepEqual(await layersOf(merged.bytes), ["KATMAN-1 true", "KATMAN-2 false", "KATMAN-1 false", "KATMAN-2 true"]);
  assert.doesNotMatch((await PDFDocument.load(merged.bytes)).getPage(0).node.toString(), /PdfBrenntLayers/u);
});

test("layers of pages that were left out are not in the output", async () => {
  const { bytes } = await splitPdf(await layered([true, false]), [[1]]);
  assert.deepEqual(await layersOf(bytes), ["KATMAN-1 true"]);
  const document = await PDFDocument.load(bytes);
  const objects = document.context.enumerateIndirectObjects().map(([, object]) => object.toString()).join("\n");
  assert.doesNotMatch(objects, /KATMAN-2/u);
});
