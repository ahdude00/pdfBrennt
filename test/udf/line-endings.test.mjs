// A UDF saved with Windows or old Mac line endings is the same document.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { parseUdf } from "../../src/udf/document.js";
import { parseXml } from "../../src/udf/xml.js";

const cases = new URL("cases/", import.meta.url);
const fail = message => { throw new Error(message); };

for (const file of readdirSync(cases).filter(name => name.endsWith(".udf"))) {
  test(`line endings of ${file}`, () => {
    const bytes = new Uint8Array(readFileSync(new URL(file, cases)));
    const source = strFromU8(unzipSync(bytes)["content.xml"]).replace(/\r\n?/gu, "\n");
    assert.match(source, /\n/u);
    const expected = parseUdf(bytes);
    for (const ending of ["\r\n", "\r"]) {
      const changed = zipSync({ "content.xml": strToU8(source.replaceAll("\n", ending)) });
      assert.deepEqual(parseUdf(changed), expected);
    }
  });
}

test("a carriage return written as a character reference stays", () => {
  assert.equal(parseXml("<a>1&#13;\r\n2</a>", fail).text, "1\r\n2");
});
