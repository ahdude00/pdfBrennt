import assert from "node:assert/strict";
import test from "node:test";
import { readEntry } from "../../src/epub/layout/contents.js";

const read = text => {
  const { text: title, number } = readEntry({ text, segments: [{ text, box: [0, 0, 1, 1] }], size: 10 });
  return [title, number];
};

test("splits a line of the contents into title and page number", () => {
  assert.deepEqual(read("2.1 Yöntem . . . . 17"), ["2.1 Yöntem", "17"]);
  assert.deepEqual(read("Önsöz......iv "), ["Önsöz", "iv"]);
  assert.deepEqual(read("Ek 3 ____ 12345"), ["Ek 3 ____ 12345", null]);
  assert.deepEqual(read("Sonuç"), ["Sonuç", null]);
});

test("long gaps are read in reasonable time", () => {
  const start = performance.now();
  for (const gap of [" ", "_", ". "]) read(`Ad${gap.repeat(3000)}son`);
  assert.ok(performance.now() - start < 1000);
});
