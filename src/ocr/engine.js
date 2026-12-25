// Worker entry for the text layer of scanned pages.
import { addTextLayer as add } from "./text-layer.js";
import fontUrl from "../udf-fonts/LiberationSans-Regular.ttf?url";

let font;

async function loadFont() {
  const response = await fetch(fontUrl);
  if (!response.ok) throw new Error(String(response.status));
  return response.arrayBuffer();
}

// Called before the pages are read. Reading takes minutes, and what is needed at the end must
// not fail then because the connection was lost or the site was updated meanwhile.
export async function prepareTextLayer() {
  try {
    font ??= await loadFont();
  } catch (cause) {
    throw new Error("Metin tanıma dosyaları yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.", { cause });
  }
  return {};
}

export async function addTextLayer(file, pages) {
  await prepareTextLayer();
  return add(await file.arrayBuffer(), pages, font);
}
