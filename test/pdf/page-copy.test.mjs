// Pages that were not chosen must not stay in the output, not even unseen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFPageLeaf, PDFRawStream, PDFString, StandardFonts,
} from "pdf-lib";
import { editPdf, mergePdfs, splitPdf } from "../../src/pdf-engine.js";

const name = value => PDFName.of(value);
const asFile = bytes => new File([bytes], "belge.pdf", { type: "application/pdf" });

// Three pages with the text SAYFA-1 … SAYFA-3. `change` adds what connects them.
async function source(change = () => {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const pages = [1, 2, 3].map(number => {
    const page = document.addPage([200, 200]);
    page.drawText(`SAYFA-${number}`, { font, x: 20, y: 100 });
    return page;
  });
  const { context } = document;
  const annotate = (page, ...annotations) => {
    const refs = annotations.map(annotation => context.register(context.obj({ Type: "Annot", Rect: [0, 0, 20, 20], ...annotation })));
    page.node.set(name("Annots"), context.obj(refs));
    return refs;
  };
  await change({ document, pages, context, annotate });
  return asFile(await document.save({ updateFieldAppearances: false }));
}

// Everything readable in a PDF: decoded streams, plus the text of every other object.
async function contents(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const objects = document.context.enumerateIndirectObjects().map(([, object]) => object);
  const text = objects.map(object => {
    if (!(object instanceof PDFRawStream)) return object.toString();
    return `${object.dict}${Buffer.from(decodePDFRawStream(object).decode()).toString("latin1")}`;
  }).join("\n").replace(/<([0-9A-F]+)>/gu, (match, hex) => Buffer.from(hex, "hex").toString("latin1"));
  return { document, text, pageObjects: objects.filter(object => object instanceof PDFPageLeaf).length };
}

const only = pageNumber => ({
  split: async file => (await splitPdf(file, [[pageNumber]])).bytes,
  merge: async file => (await mergePdfs([{ file, pages: [pageNumber] }, { file, pages: [pageNumber] }])).bytes,
  edit: async file => (await editPdf(file, [{ pageNumber, rotation: 0 }])).bytes,
});

async function assertOnlyFirstPage(file, operations = Object.keys(only(1))) {
  for (const operation of operations) {
    const { document, text, pageObjects } = await contents(await only(1)[operation](file));
    assert.equal(pageObjects, document.getPageCount(), `${operation}: a page object is hidden in the output`);
    assert.match(text, /SAYFA-1/u, operation);
    assert.doesNotMatch(text, /SAYFA-[23]|GIZLI/u, `${operation}: content of another page is in the output`);
  }
}

const connections = {
  "a link destination": ({ pages, annotate }) => annotate(pages[0], { Subtype: "Link", Dest: [pages[1].ref, "Fit"] }),
  "a GoTo action": ({ pages, annotate }) => annotate(pages[0], { Subtype: "Link", A: { S: "GoTo", D: [pages[2].ref, "Fit"] } }),
  "a chained action": ({ pages, annotate }) => annotate(pages[0], {
    Subtype: "Link", A: { S: "URI", URI: PDFString.of("https://example.com"), Next: { S: "GoTo", D: [pages[1].ref, "Fit"] } },
  }),
  "a page action": ({ pages, context }) => pages[0].node.set(name("AA"), context.obj({ O: { S: "GoTo", D: [pages[1].ref, "Fit"] } })),
  "an article thread": ({ pages, context }) => {
    const beads = pages.map(() => context.nextRef());
    beads.forEach((bead, index) => context.assign(bead, context.obj({ N: beads[(index + 1) % 3], V: beads[(index + 2) % 3], P: pages[index].ref })));
    pages[0].node.set(name("B"), context.obj([beads[0]]));
  },
};
for (const [title, change] of Object.entries(connections)) {
  test(`${title} does not bring other pages`, async () => assertOnlyFirstPage(await source(change)));
}

test("a form field on several pages does not bring those pages", async () => {
  await assertOnlyFirstPage(await source(({ document, pages }) => {
    const field = document.getForm().createTextField("ad");
    field.setText("DEGER");
    for (const page of pages) field.addToPage(page, { width: 100, height: 20 });
  }));
});

test("values of fields on other pages are left out", async () => {
  const file = await source(({ document, pages, context, annotate }) => {
    const parent = context.nextRef();
    const [own] = annotate(pages[0], { Subtype: "Widget", FT: "Tx", T: PDFString.of("ad"), V: PDFString.of("DEGER"), Parent: parent });
    const [other] = annotate(pages[1], { Subtype: "Widget", FT: "Tx", T: PDFString.of("tc"), V: PDFString.of("GIZLI"), Parent: parent });
    context.assign(parent, context.obj({ T: PDFString.of("form"), Kids: [own, other] }));
    document.catalog.set(name("AcroForm"), context.obj({ Fields: [parent] }));
  });
  await assertOnlyFirstPage(file, ["split", "merge"]);
  assert.match((await contents(await only(1).split(file))).text, /DEGER/u);
});

// One resource dictionary for all pages, as FPDF and others write it.
const sharedResources = ({ pages, context }) => {
  const image = text => context.register(context.stream(text, { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
  const form = context.register(context.stream("/Ic#20Resim Do", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] }));
  const resources = context.obj({ Font: pages[0].node.Resources().get(name("Font")), XObject: { Im1: image("BIRINCI"), Im2: image("GIZLI-RESIM"), Fm1: form }, ExtGState: {} });
  resources.lookup(name("XObject")).set(name("Ic Resim"), image("FORMDAKI"));
  const shared = context.register(resources);
  pages.forEach((page, index) => {
    page.node.set(name("Resources"), shared);
    const drawing = context.register(context.stream(index === 0 ? "q /Im1 Do Q /Fm1 Do" : "q /Im2 Do Q"));
    page.node.addContentStream(drawing);
  });
};

test("images of other pages in shared resources are left out and used ones are kept", async () => {
  const file = await source(sharedResources);
  await assertOnlyFirstPage(file);
  for (const operation of ["split", "merge", "edit"]) {
    const { text } = await contents(await only(1)[operation](file));
    assert.match(text, /BIRINCI/u, operation);
    assert.match(text, /FORMDAKI/u, operation);
  }
  const { text } = await contents(await only(2).split(file));
  assert.match(text, /GIZLI-RESIM/u);
  assert.doesNotMatch(text, /BIRINCI|FORMDAKI/u);
});

test("every part of a split holds its own pages only, in the chosen order", async () => {
  const file = await source(({ pages, annotate }) => {
    pages.forEach((page, index) => annotate(page, { Subtype: "Link", Dest: [pages[(index + 1) % 3].ref, "Fit"] }));
  });
  const { bytes, fileCount } = await splitPdf(file, [[3, 1], [2], [1]]);
  assert.equal(fileCount, 3);
  const parts = Object.entries(unzipSync(bytes)).sort(([a], [b]) => a.localeCompare(b));
  const found = [];
  for (const [, part] of parts) {
    const { document, text, pageObjects } = await contents(part);
    assert.equal(pageObjects, document.getPageCount());
    found.push([...new Set(text.match(/SAYFA-\d/gu))].sort());
  }
  assert.deepEqual(found, [["SAYFA-1", "SAYFA-3"], ["SAYFA-2"], ["SAYFA-1"]]);
});

test("annotations of the chosen page stay and belong to the new page", async () => {
  const file = await source(({ pages, context, annotate }) => {
    const [, note, popup] = annotate(pages[0], { Subtype: "Link", A: { S: "URI", URI: PDFString.of("https://example.com") } },
      { Subtype: "Text", Contents: PDFString.of("NOT"), P: pages[0].ref }, { Subtype: "Popup", P: pages[0].ref });
    context.lookup(note).set(name("Popup"), popup);
    context.lookup(popup).set(name("Parent"), note);
  });
  for (const operation of ["split", "merge", "edit"]) {
    const { document, text } = await contents(await only(1)[operation](file));
    const page = document.getPage(0);
    const annotations = page.node.lookup(name("Annots"), PDFArray);
    assert.equal(annotations.size(), 3, operation);
    for (let index = 0; index < 3; index += 1) assert.equal(annotations.lookup(index, PDFDict).get(name("P")), page.ref, operation);
    assert.match(text, /https:\/\/example\.com/u, operation);
    assert.ok(annotations.lookup(1, PDFDict).lookup(name("Popup")) instanceof PDFDict, operation);
  }
});
