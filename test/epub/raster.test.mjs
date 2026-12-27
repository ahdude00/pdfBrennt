import assert from "node:assert/strict";
import test from "node:test";
import { pictureSizes, sizedSvg } from "../../src/epub/raster.js";

const area = sizes => sizes.reduce((sum, size) => sum + (size ? size.width * size.height : 0), 0);

test("a drawing gets the pixels of a 300 dpi reader", () => {
  assert.deepEqual(pictureSizes([{ width: 288, height: 96 }]), [{ width: 900, height: 300 }]);
  // As wide as the largest reader, not wider.
  assert.deepEqual(pictureSizes([{ width: 930, height: 100 }]), [{ width: 1860, height: 200 }]);
});

test("no picture and no book grows past its limit", () => {
  for (const [phone, picture, book] of [[true, 3e6, 120e6], [false, 6e6, 400e6]]) {
    for (const drawing of [{ width: 600, height: 900 }, { width: 100, height: 90000 }, { width: 50000, height: 40000 }]) {
      const [size] = pictureSizes([drawing], phone);
      assert.ok(area([size]) <= picture * 1.01 && Math.max(size.width, size.height) <= 4096, JSON.stringify(size));
    }
    const many = pictureSizes(Array(200).fill({ width: 600, height: 800 }), phone);
    assert.ok(area(many) <= book * 1.01);
    // They get coarser together and none is left out.
    assert.ok(many.every(size => size.width === many[0].width && size.width >= 600));
    const far = pictureSizes(Array(2000).fill({ width: 600, height: 800 }), phone);
    assert.ok(area(far) <= book * 1.01);
    assert.ok(far[0].width === 600 && far.at(-1) === null);
  }
});

test("a drawing without a size is left out", () => {
  assert.deepEqual(pictureSizes([{ width: 0, height: 5 }, { width: NaN, height: 5 }, { width: 96, height: 96 }]), [null, null, { width: 300, height: 300 }]);
});

test("the picture names its size in pixels itself", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20" width="10" height=\'20\'><rect width="5" height="5"/></svg>';
  assert.equal(sizedSvg(svg, { width: 100, height: 200 }),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20" width="100" height="200"><rect width="5" height="5"/></svg>');
});
