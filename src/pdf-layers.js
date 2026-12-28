// Takes the layers of copied pages along. Which layers are hidden stands in the catalog of a
// document and not on its pages: without it, every hidden layer of a copied page would show.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFStream, PDFString } from "pdf-lib";

const key = name => PDFName.of(name);
const properties = key("OCProperties");
// Lives on a page only while it is copied, so that the layers are copied together with the page.
const carrier = key("PdfBrenntLayers");
// The order in the list of layers, what printing and zooming change, and layers that exclude others.
const settings = ["Order", "AS", "Locked", "RBGroups"].map(key);
const deepest = 32;

const refsIn = array => (array instanceof PDFArray ? array.asArray().filter(entry => entry instanceof PDFRef) : []);

// The layers that the pages use.
function usedLayers(context, nodes, layers) {
  const used = new Set();
  const seen = new Set();
  const pending = nodes.flatMap(node => [node.Resources(), ...node.entries().filter(([name]) => name !== key("Parent")).map(([, value]) => value)]);
  while (pending.length) {
    let value = pending.pop();
    if (value instanceof PDFRef) {
      if (seen.has(value)) continue;
      seen.add(value);
      if (layers.has(value)) {
        used.add(value);
        continue;
      }
      value = context.lookup(value);
    }
    if (value instanceof PDFStream) value = value.dict;
    if (value instanceof PDFArray) for (const entry of value.asArray()) pending.push(entry);
    else if (value instanceof PDFDict) for (const entry of value.values()) pending.push(entry);
  }
  return used;
}

// A copy of a setting without the layers that are not used. Undefined when nothing is left.
function onlyUsed(value, { context, layers, used }, depth = 0) {
  const state = { context, layers, used };
  if (depth > deepest) return undefined;
  if (value instanceof PDFRef) {
    if (layers.has(value)) return used.has(value) ? value : undefined;
    return onlyUsed(context.lookup(value), state, depth + 1);
  }
  if (value instanceof PDFArray) {
    const entries = value.asArray().map(entry => onlyUsed(entry, state, depth + 1)).filter(Boolean);
    // The name of a group of layers says nothing without them.
    if (entries.every(entry => entry instanceof PDFString || entry instanceof PDFHexString)) return undefined;
    return context.obj(entries);
  }
  if (value instanceof PDFDict) {
    const result = context.obj({});
    for (const [name, entry] of value.entries()) {
      const kept = onlyUsed(entry, state, depth + 1);
      if (kept) result.set(name, kept);
    }
    return result;
  }
  return value;
}

// Returns the function that copies pages of `source` to `output`, given by index, with their layers.
export function layeredCopier(source) {
  const { context } = source;
  const own = source.catalog.lookup(properties);
  const layers = new Set(own instanceof PDFDict ? refsIn(own.lookup(key("OCGs"))) : []);
  if (!layers.size) return (output, indices) => output.copyPages(source, indices);

  const view = own.lookup(key("D"));
  const setting = name => (view instanceof PDFDict ? view.lookup(name) : undefined);
  const [on, off] = ["ON", "OFF"].map(name => new Set(refsIn(setting(key(name)))));
  const usuallyHidden = setting(key("BaseState")) === key("OFF");
  const isHidden = layer => off.has(layer) || (usuallyHidden && !on.has(layer));

  return async (output, indices) => {
    const nodes = [...new Set(indices)].map(index => source.getPage(index).node);
    const used = usedLayers(context, nodes, layers);
    if (!used.size) return output.copyPages(source, indices);
    const carried = context.obj({ OCGs: [...used], OFF: [...used].filter(isHidden) });
    for (const name of settings) {
      const value = onlyUsed(setting(name), { context, layers, used });
      if (value instanceof PDFArray) carried.set(name, value);
    }
    nodes[0].set(carrier, carried);
    try {
      const copies = await output.copyPages(source, indices);
      addLayers(output, copies[0].node.lookup(carrier, PDFDict));
      for (const { node } of copies) node.delete(carrier);
      return copies;
    } finally {
      nodes[0].delete(carrier);
    }
  };
}

function addLayers(output, carried) {
  if (!output.catalog.has(properties)) output.catalog.set(properties, output.context.obj({ OCGs: [], D: { OFF: [] } }));
  const all = output.catalog.lookup(properties, PDFDict);
  const view = all.lookup(key("D"), PDFDict);
  for (const [name, entries] of carried.entries()) {
    const target = name === key("OCGs") ? all : view;
    if (!target.has(name)) target.set(name, output.context.obj([]));
    for (const entry of entries.asArray()) target.lookup(name, PDFArray).push(entry);
  }
}
