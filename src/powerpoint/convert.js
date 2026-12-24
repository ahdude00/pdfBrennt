// PPTX → PDF conversion core. It has no browser dependencies: the caller supplies the
// bundled fonts through `loadFont`.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { Ream } from "reamkit";
import { pptxReader } from "../../node_modules/reamkit/dist/esm/pptx/pptx-reader.js";
import { fontSource, OfficeError, openDocument, renderFlow } from "../office/shared.js";
import { parseXml } from "../udf/xml.js";

const names = { format: "PPTX", extension: ".pptx", program: "PowerPoint’te", legacyExtension: ".ppt" };
const presentationPath = "ppt/presentation.xml";

function parse(part) {
  return parseXml(strFromU8(part), message => { throw new Error(message ?? "Invalid XML."); });
}

// The paths of the slides in the order of the presentation, hidden ones included.
function slidePaths(parts) {
  const relations = new Map(parse(parts["ppt/_rels/presentation.xml.rels"]).children
    .map(({ attributes }) => [attributes.Id, attributes.Target]));
  const root = parse(parts[presentationPath]);
  const list = root.children.find(({ name }) => name === "p:sldIdLst")?.children ?? [];
  const paths = list.map(({ attributes }) => new URL(relations.get(attributes["r:id"]) ?? "", "file:///ppt/").pathname.slice(1));
  return { first: Number(root.attributes.firstSlideNum ?? 1), paths };
}

// PowerPoint draws a link in the link colour of the theme and underlines it, whatever the
// text around it looks like. Newer files can keep the colour of the text.
function styleLink(match, attributes, content) {
  if (!content.includes("<a:hlinkClick")) return match;
  const underlined = /\su="/u.test(attributes) ? attributes.replace(/\su="[^"]*"/u, ' u="sng"') : `${attributes} u="sng"`;
  if (/hlinkClr\b[^>]*\bval="tx"/u.test(content)) return `<a:rPr${underlined}>${content}</a:rPr>`;
  const [outline = ""] = /^\s*<a:ln\b(?:[^>]*\/>|[\s\S]*?<\/a:ln>)/u.exec(content) ?? [];
  const rest = content.slice(outline.length).replace(/^\s*<a:(solidFill|gradFill|noFill|blipFill|pattFill)\b(?:[^>]*\/>|[\s\S]*?<\/a:\1>)/u, "");
  return `<a:rPr${underlined}>${outline}<a:solidFill><a:schemeClr val="hlink"/></a:solidFill>${rest}</a:rPr>`;
}

// A slide keeps the number it had when it was last saved, or only a sign for it.
function numberSlide(xml, number) {
  return xml.replace(/(<a:fld\b[^>]*\btype="slidenum"[^>]*>(?:(?!<\/a:fld>)[\s\S])*?<a:t)(?:\s*\/>|>[^<]*<\/a:t>)/gu, `$1>${number}</a:t>`);
}

function prepareSlides(bytes) {
  const parts = unzipSync(bytes);
  const { first, paths } = slidePaths(parts);
  paths.forEach((path, index) => {
    if (!parts[path]) return;
    const xml = strFromU8(parts[path]);
    parts[path] = strToU8(numberSlide(xml, first + index).replace(/<a:rPr\b((?:[^>"]|"[^"]*")*?)(?<!\/)>((?:(?!<\/a:rPr>)[\s\S])*)<\/a:rPr>/gu, styleLink));
  });
  return zipSync(parts, { level: 0 });
}

const open = (bytes, prepare) => openDocument(bytes, input => {
  // Ream.parse also recognises encrypted packages, which cannot be unzipped.
  const packed = input[0] === 0x50 && input[1] === 0x4b;
  return Ream.parse(prepare && packed ? prepareSlides(input) : input, { readers: [pptxReader] });
}, names);

const hiddenSlides = losses => Number(/^(\d+) hidden slide/u.exec(losses.find(({ detail }) => /hidden slide/u.test(detail))?.detail ?? "")?.[1] ?? 0);

function checkSlides({ losses }) {
  if (!losses.some(({ detail }) => detail === "presentation has no slides")) return;
  throw new OfficeError(hiddenSlides(losses) ? "Sunumdaki bütün slaytlar gizli." : "Sunumda slayt yok.");
}

export function inspectPowerPoint(bytes) {
  checkSlides(open(bytes, false));
}

export async function convertPowerPoint(bytes, { customFonts = new Map(), loadFont }) {
  const document = open(bytes, true);
  checkSlides(document);
  const { flow, losses } = document;
  const result = await renderFlow(flow, losses, { fonts: fontSource(flow.fontTable, customFonts, loadFont), loadFont });
  const hidden = hiddenSlides(losses);
  if (hidden) result.warnings.push(`${hidden} gizli slayt PDF’ye eklenmedi.`);
  return result;
}
