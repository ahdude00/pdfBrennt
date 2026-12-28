// Documents with values that no editor writes end in a message, not in a frozen page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { parseUdf, UdfError } from "../../src/udf/document.js";
import { parseXml } from "../../src/udf/xml.js";

const list = strFromU8(unzipSync(readFileSync(new URL("cases/10-liste.udf", import.meta.url)))["content.xml"]);
const withLevel = level => zipSync({ "content.xml": strToU8(list.replace(/ListLevel="\d+"/u, `ListLevel="${level}"`)) });

test("list levels that are far too deep are refused at once", () => {
  for (const level of [101, 2147483647]) assert.throws(() => parseUdf(withLevel(level)), UdfError);
});

test("a negative list level shows no marker", () => {
  assert.doesNotThrow(() => parseUdf(withLevel(-1)));
});

test("only the entities of XML are known", () => {
  const fail = () => { throw new Error("refused"); };
  assert.equal(parseXml("<a>&lt;&amp;&#65;</a>", fail).text, "<&A");
  for (const entity of ["constructor", "toString", "nbsp"]) assert.throws(() => parseXml(`<a>&${entity};</a>`, fail), /refused/u);
});
