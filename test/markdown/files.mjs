// Small Office files written by hand, so that each test shows what is in its file.
import { strToU8, zipSync } from "fflate";

const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const main = { word: "http://schemas.openxmlformats.org/wordprocessingml/2006/main", excel: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", powerpoint: "http://schemas.openxmlformats.org/presentationml/2006/main" };
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

// [[id, type, target, external]] → the part that holds the relations.
const relations = list => `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, external]) =>
  `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;

function pack(parts, types) {
  const overrides = Object.entries(types).map(([path, type]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join("");
  return zipSync(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrides}</Types>`,
    ...parts,
  }).map(([path, content]) => [path, typeof content === "string" ? strToU8(content) : content])));
}

const w = `xmlns:w="${main.word}" xmlns:r="${office}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml"`;

export const p = (inner, properties = "") => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${inner}</w:p>`;
export const r = (text, properties = "") => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;

// others: { footnotes: "…", comments: "…", header1: "…" } with the inner XML of these parts.
export function docx(body, { others = {}, links = [], section = "" } = {}) {
  const roots = { footnotes: "footnotes", endnotes: "endnotes", comments: "comments", numbering: "numbering", header1: "hdr", footer1: "ftr" };
  const kinds = { header1: "header", footer1: "footer" };
  const parts = { "_rels/.rels": relations([["rId1", "officeDocument", "word/document.xml"]]), "word/document.xml": `${head}<w:document ${w}><w:body>${body}<w:sectPr>${section}</w:sectPr></w:body></w:document>` };
  const types = { "word/document.xml": "wordprocessingml.document.main" };
  const list = links.map(([id, target]) => [id, "hyperlink", target, true]);
  for (const [name, inner] of Object.entries(others)) {
    parts[`word/${name}.xml`] = `${head}<w:${roots[name]} ${w}>${inner}</w:${roots[name]}>`;
    types[`word/${name}.xml`] = `wordprocessingml.${kinds[name] ?? name}`;
    list.push([`x${name}`, kinds[name] ?? name, `${name}.xml`]);
  }
  parts["word/_rels/document.xml.rels"] = relations(list);
  return pack(parts, types);
}

// sheets: [{ name, state, rows: inner XML of sheetData, before, after }]. Texts stand in the cells.
export function xlsx(sheets, { formats = [], names = "", comments } = {}) {
  const parts = {
    "_rels/.rels": relations([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `${head}<workbook xmlns="${main.excel}" xmlns:r="${office}"><sheets>${sheets.map(({ name, state }, index) => `<sheet name="${name}" sheetId="${index + 1}"${state ? ` state="${state}"` : ""} r:id="s${index + 1}"/>`).join("")}</sheets>${names ? `<definedNames>${names}</definedNames>` : ""}</workbook>`,
    "xl/_rels/workbook.xml.rels": relations([...sheets.map((_, index) => [`s${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`]), ["st", "styles", "styles.xml"]]),
    "xl/styles.xml": `${head}<styleSheet xmlns="${main.excel}"><numFmts count="${formats.length}">${formats.map((code, index) => `<numFmt numFmtId="${164 + index}" formatCode="${code}"/>`).join("")}</numFmts><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellXfs count="${formats.length + 1}"><xf numFmtId="0"/>${formats.map((_, index) => `<xf numFmtId="${164 + index}" applyNumberFormat="1"/>`).join("")}</cellXfs></styleSheet>`,
  };
  const types = { "xl/workbook.xml": "spreadsheetml.sheet.main", "xl/styles.xml": "spreadsheetml.styles" };
  sheets.forEach(({ rows, before = "", after = "" }, index) => {
    parts[`xl/worksheets/sheet${index + 1}.xml`] = `${head}<worksheet xmlns="${main.excel}" xmlns:r="${office}">${before}<sheetData>${rows}</sheetData>${after}</worksheet>`;
    types[`xl/worksheets/sheet${index + 1}.xml`] = "spreadsheetml.worksheet";
  });
  if (comments) {
    parts["xl/comments1.xml"] = `${head}<comments xmlns="${main.excel}">${comments}</comments>`;
    parts["xl/worksheets/_rels/sheet1.xml.rels"] = relations([["c1", "comments", "../comments1.xml"]]);
    types["xl/comments1.xml"] = "spreadsheetml.comments";
  }
  return pack(parts, types);
}

export const cell = (ref, text) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
export const value = (ref, number, { style = 0, formula = "" } = {}) => `<c r="${ref}" s="${style}">${formula}<v>${number}</v></c>`;
export const row = (number, cells, more = "") => `<row r="${number}"${more}>${cells}</row>`;

export const box = (id, text, { kind = "", more = "" } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"${more}/><p:cNvSpPr/><p:nvPr>${kind ? `<p:ph type="${kind}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="900000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${text.split("\n").map(line => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

// slides: [{ shapes, hidden, notes, comments, diagram }], all but `hidden` as inner XML.
export function pptx(slides) {
  const space = `xmlns:p="${main.powerpoint}" xmlns:a="${drawing}" xmlns:r="${office}"`;
  const tree = shapes => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
  const parts = {
    "_rels/.rels": relations([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${head}<p:presentation ${space}><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="s${index + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relations(slides.map((_, index) => [`s${index + 1}`, "slide", `slides/slide${index + 1}.xml`])),
  };
  const types = { "ppt/presentation.xml": "presentationml.presentation.main" };
  slides.forEach(({ shapes, hidden, notes, comments, diagram }, index) => {
    const number = index + 1;
    parts[`ppt/slides/slide${number}.xml`] = `${head}<p:sld ${space}${hidden ? ' show="0"' : ""}>${tree(shapes)}</p:sld>`;
    types[`ppt/slides/slide${number}.xml`] = "presentationml.slide";
    const list = [];
    if (notes) {
      list.push(["n", "notesSlide", `../notesSlides/notesSlide${number}.xml`]);
      parts[`ppt/notesSlides/notesSlide${number}.xml`] = `${head}<p:notes ${space}>${tree(notes)}</p:notes>`;
    }
    if (comments) {
      list.push(["c", "comments", `../comments/comment${number}.xml`]);
      parts[`ppt/comments/comment${number}.xml`] = `${head}<p:cmLst ${space}>${comments}</p:cmLst>`;
    }
    if (diagram) {
      list.push(["d", "diagramData", `../diagrams/data${number}.xml`]);
      parts[`ppt/diagrams/data${number}.xml`] = `${head}<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="${drawing}">${diagram}</dgm:dataModel>`;
    }
    parts[`ppt/slides/_rels/slide${number}.xml.rels`] = relations(list);
  });
  return pack(parts, types);
}
