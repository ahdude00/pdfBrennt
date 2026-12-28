// Copies pages between documents without the pages that were left out. pdf-lib copies
// everything a page refers to, and links, actions, form fields and shared resources can
// refer to the other pages or their content. That content would stay in the output unseen.
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream,
} from "pdf-lib";
import { drawFormFields } from "./pdf-form-fields.js";
import { layeredCopier } from "./pdf-layers.js";

const key = name => PDFName.of(name);

export function* pageAnnotations(pages) {
  for (const page of pages) {
    const entries = page.node.lookup(key("Annots"));
    if (!(entries instanceof PDFArray)) continue;
    for (let index = entries.size() - 1; index >= 0; index--) {
      yield { page, entries, index, annotation: entries.lookup(index) };
    }
  }
}

export function hasInternalDestination(annotation) {
  if (!(annotation instanceof PDFDict)) return false;
  const action = annotation.lookup(key("A"));
  return annotation.has(key("Dest"))
    || (action instanceof PDFDict && action.lookup(key("S")) === key("GoTo"));
}

// The annotations of a page and the form fields they belong to.
function annotationRefs(node) {
  const refs = new Set();
  const entries = node.lookup(key("Annots"));
  if (!(entries instanceof PDFArray)) return refs;
  for (let index = 0; index < entries.size(); index += 1) {
    const entry = entries.get(index);
    if (entry instanceof PDFRef) refs.add(entry);
    let field = entries.lookup(index);
    if (!(field instanceof PDFDict) || field.lookup(key("Subtype")) !== key("Widget")) continue;
    for (;;) {
      const parent = field.get(key("Parent"));
      if (!(parent instanceof PDFRef) || refs.has(parent)) break;
      refs.add(parent);
      field = node.context.lookup(parent);
      if (!(field instanceof PDFDict)) break;
    }
  }
  return refs;
}

function formFieldRefs(document) {
  const refs = new Set();
  const form = document.catalog.lookup(key("AcroForm"));
  const pending = form instanceof PDFDict ? [form.lookup(key("Fields"))] : [];
  while (pending.length) {
    const entries = pending.pop();
    if (!(entries instanceof PDFArray)) continue;
    for (const entry of entries.asArray()) {
      if (!(entry instanceof PDFRef) || refs.has(entry)) continue;
      refs.add(entry);
      const field = document.context.lookup(entry);
      if (field instanceof PDFDict) pending.push(field.lookup(key("Kids")));
    }
  }
  return refs;
}

// The names in a content stream. Bytes of strings and inline images can add names that
// are not there, which only keeps more than needed.
function contentNames(streams) {
  const names = new Set();
  const decoder = new TextDecoder("latin1");
  for (const stream of streams) {
    const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents();
    for (const [, name] of decoder.decode(bytes).matchAll(/\/([^\s\0()<>[\]{}/%]+)/gu)) names.add(PDFName.of(name));
  }
  return names;
}

// Many PDF writers give all pages one resource dictionary that lists the images of the whole
// document. Gives this page a dictionary with only the images and forms it draws.
function keepOwnXObjects(node) {
  const resources = node.Resources();
  const objects = resources?.lookup(key("XObject"));
  if (!(objects instanceof PDFDict) || !objects.keys().length) return;
  const fonts = resources.lookup(key("Font"));
  for (const name of fonts instanceof PDFDict ? fonts.keys() : []) {
    const font = fonts.lookup(name);
    // The glyphs of such a font may draw objects of the page.
    if (font instanceof PDFDict && font.lookup(key("Subtype")) === key("Type3") && !font.has(key("Resources"))) return;
  }

  const contents = node.lookup(key("Contents"));
  const used = new Set();
  const pending = [contents instanceof PDFArray ? contents.asArray().map(entry => node.context.lookup(entry)) : [contents]];
  try {
    while (pending.length) {
      const streams = pending.pop().filter(stream => stream instanceof PDFStream);
      for (const name of contentNames(streams)) {
        if (used.has(name) || !objects.has(name)) continue;
        used.add(name);
        // A form without resources of its own uses those of the page.
        const object = objects.lookup(name);
        if (object instanceof PDFStream && object.dict.lookup(key("Subtype")) === key("Form")
          && !object.dict.has(key("Resources"))) pending.push([object]);
      }
    }
  } catch {
    // Without readable content it is unknown what the page draws. Keep the page intact.
    return;
  }
  if (used.size === objects.keys().length) return;
  const ownObjects = objects.clone(node.context);
  for (const name of objects.keys()) if (!used.has(name)) ownObjects.delete(name);
  const ownResources = resources.clone(node.context);
  ownResources.set(key("XObject"), ownObjects);
  node.set(key("Resources"), ownResources);
}

// Prepares a loaded document for copying and returns the function that copies pages of it,
// given by index, to the end of another document. The source document cannot be used for
// anything else afterwards. `fields` counts the form fields that were drawn into the pages and
// those whose value has no drawing.
export function pageCopier(source, fields = { drawn: 0, missing: 0 }) {
  const { context } = source;
  const pages = source.getPages();
  const leaves = new Set(pages.map(page => page.node));
  const copyPages = layeredCopier(source);
  const detached = new Map();
  const detach = ref => {
    const object = context.lookup(ref);
    if (object) detached.set(ref, object);
    context.delete(ref);
  };

  // Includes page objects that are not in the page tree, as earlier tools may have left them.
  const pageRefs = pages.map(page => page.ref);
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFPageLeaf)) continue;
    leaves.add(object);
    pageRefs.push(ref);
  }
  const ownRefs = new Map([...leaves].map(node => [node, annotationRefs(node)]));
  const optionalRefs = new Set([...formFieldRefs(source), ...[...ownRefs.values()].flatMap(refs => [...refs])]);
  // A copied page is reached directly, so no reference to a page has to resolve.
  for (const ref of pageRefs) context.delete(ref);
  for (const ref of optionalRefs) detach(ref);

  return async function copyPagesTo(output, indices) {
    const selected = [...new Set(indices)].map(index => pages[index]);
    const kept = new Set(selected.flatMap(page => [...ownRefs.get(page.node)]));
    for (const ref of kept) if (detached.has(ref)) context.assign(ref, detached.get(ref));
    try {
      for (const page of selected) {
        const { drawn, missing } = drawFormFields(page);
        fields.drawn += drawn;
        fields.missing += missing;
      }
      if (selected.length < pages.length) for (const { node } of selected) keepOwnXObjects(node);
      for (const { entries, index, annotation } of pageAnnotations(selected)) {
        if (!(annotation instanceof PDFDict) || hasInternalDestination(annotation)) entries.remove(index);
      }
      const copies = await copyPages(output, indices);
      for (const page of copies) output.addPage(page);
      for (const { page, annotation } of pageAnnotations(copies)) annotation.set(key("P"), page.ref);
      return copies;
    } finally {
      for (const ref of kept) context.delete(ref);
    }
  };
}
