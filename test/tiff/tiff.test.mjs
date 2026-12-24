// TIFF files that decode without an error must decode to the right pixels.
// make-cases.py writes the files with other encoders.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName } from "pdf-lib";
import { embedTiffPage, readTiff } from "../../src/tiff-engine.js";

async function decode(file) {
  const bytes = readFileSync(new URL(file, import.meta.url));
  const tiff = readTiff(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const document = await PDFDocument.create();
  const { ref } = embedTiffPage(document, tiff, 0);
  const image = document.context.lookup(ref);
  return { pixels: inflateSync(image.getContents()), bits: image.dict.get(PDFName.of("BitsPerComponent")).asNumber() };
}

function assertPixels(actual, expected) {
  assert.equal(actual.length, expected.length);
  const wrong = expected.findIndex((value, index) => value !== actual[index]);
  assert.equal(wrong, -1, `first wrong byte at ${wrong}`);
}

test("LZW that fills the whole code table", async () => {
  let state = 1n;
  const expected = Array.from({ length: 80 * 90 }, () => {
    state = (state * 1103515245n + 12345n) & 0x7fffffffn;
    return Number(state >> 16n & 255n);
  });
  assertPixels((await decode("lzw-dolu-tablo.tif")).pixels, expected);
});

test("LZW tiles with a predictor", async () => {
  const expected = [];
  for (let y = 0; y < 80; y += 1) for (let x = 0; x < 90; x += 1) expected.push(x * 2, y * 3, (x + y) % 256);
  assertPixels((await decode("lzw-karo.tif")).pixels, expected);
});

for (const file of ["fax-g3-1d.tif", "fax-g3-2d.tif"]) {
  test(`fax page with a white margin in its first row: ${file}`, async () => {
    const expected = Array(40 * 216).fill(0xff);
    const ink = (top, bottom, left, right) => {
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) expected[y * 216 + (x >> 3)] &= ~(0x80 >> (x & 7));
    };
    ink(0, 10, 100, 700);
    ink(20, 30, 300, 900);
    const { pixels, bits } = await decode(file);
    assert.equal(bits, 1);
    assertPixels(pixels, expected);
  });
}
