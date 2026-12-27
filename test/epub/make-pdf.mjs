// Writes small PDFs by hand for the tests, so that each one holds exactly the instructions it
// is about. "@name" stands for a reference to the object with that name.
import { deflateSync } from "node:zlib";

const bytesOf = value => (typeof value === "string" ? Buffer.from(value, "latin1") : Buffer.from(value));

// `objects`: { name: "<< … >>" } or { name: { dict: "…", data, flate } } for a stream.
// `pages`: [{ content, resources: "/Font << /F1 @font >>", more: "/Rotate 90", box }].
export function makePdf({ objects = {}, pages, catalog = "", info = "", tail = "" }) {
  const all = { ...objects };
  pages.forEach(({ content, resources = "", more = "", box = [0, 0, 200, 200] }, index) => {
    all[`page${index + 1}`] = `<< /Type /Page /Parent @pages /MediaBox [${box.join(" ")}] /Contents @content${index + 1} /Resources << ${resources} >> ${more} >>`;
    all[`content${index + 1}`] = { dict: "", data: content };
  });
  all.pages = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `@page${index + 1}`).join(" ")}] >>`;
  all.catalog = `<< /Type /Catalog /Pages @pages ${catalog} >>`;
  if (info) all.info = `<< ${info} >>`;
  const names = Object.keys(all);
  const link = text => text.replace(/@([A-Za-z]\w*)/g, (_, name) => {
    if (!names.includes(name)) throw new Error(`No object ${name}`);
    return `${names.indexOf(name) + 1} 0 R`;
  });
  const parts = [bytesOf("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  const offsets = [];
  let length = parts[0].length;
  const push = value => {
    parts.push(bytesOf(value));
    length += parts.at(-1).length;
  };
  names.forEach((name, index) => {
    offsets.push(length);
    const value = all[name];
    push(`${index + 1} 0 obj\n`);
    if (typeof value === "string") push(link(value));
    else {
      const data = value.flate ? deflateSync(bytesOf(value.data)) : bytesOf(value.data);
      push(`<< ${link(value.dict)} /Length ${data.length}${value.flate ? " /Filter /FlateDecode" : ""} >>\nstream\n`);
      push(data);
      push("\nendstream");
    }
    push("\nendobj\n");
  });
  const start = length;
  push(`xref\n0 ${names.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size ${names.length + 1} /Root ${names.indexOf("catalog") + 1} 0 R${info ? ` /Info ${names.indexOf("info") + 1} 0 R` : ""} >>\nstartxref\n${start}\n%%EOF${tail}`);
  return new Uint8Array(Buffer.concat(parts));
}

// A whole TrueType font as a font with two-byte codes that are the numbers of the glyphs.
// `letters` maps a glyph to its text; null leaves the table of letters out.
export function trueTypeObjects(name, data, { widths = {}, letters = null, more = "" } = {}) {
  const hex = value => value.toString(16).padStart(4, "0");
  const objects = {
    [name]: `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [@${name}Cid]${letters ? ` /ToUnicode @${name}Map` : ""} >>`,
    [`${name}Cid`]: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor @${name}Info /CIDToGIDMap /Identity /DW 500 /W [${Object.entries(widths).map(([glyph, width]) => `${glyph} [${width}]`).join(" ")}] >>`,
    [`${name}Info`]: `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [-200 -300 1200 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 @${name}File ${more} >>`,
    [`${name}File`]: { dict: `/Length1 ${data.length}`, data, flate: true },
  };
  if (letters) {
    const rows = Object.entries(letters).map(([glyph, text]) => `<${hex(Number(glyph))}> <${[...Array(text.length).keys()].map(at => hex(text.charCodeAt(at))).join("")}>`);
    objects[`${name}Map`] = { dict: "", data: `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def\n1 begincodespacerange <0000> <ffff> endcodespacerange\n${rows.length} beginbfchar\n${rows.join("\n")}\nendbfchar endcmap end end` };
  }
  return objects;
}
