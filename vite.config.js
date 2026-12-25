import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { reamkitNumbers } from "./tools/office/reamkit.mjs";

export default defineConfig({
  base: "./",
  // The TIFF decoder is only reached through a dynamic import in the worker. Pre-bundle it so the
  // dev server does not reload the page the first time a TIFF is opened. reamkit is not bundled
  // beforehand, because one of its modules is replaced.
  optimizeDeps: { include: ["utif", "tesseract.js", "reamkit > fast-xml-parser"], exclude: ["reamkit"] },
  // Lets the worker load the Office engine separately, when it is needed.
  worker: { format: "es", plugins: () => [reamkitNumbers()] },
  plugins: [
    // The dev server uses these plugins for the worker’s modules too.
    { ...reamkitNumbers(), apply: "serve" },
    viteStaticCopy({
      targets: [
        {
          src: [
            "node_modules/pdfjs-dist/{cmaps,iccs,standard_fonts,wasm}/**/*",
            "node_modules/pdfjs-dist/LICENSE",
          ],
          dest: "pdfjs",
          rename: { stripBase: 2 },
        },
        {
          // The text recognition engine loads these itself. It picks the core that the browser can run.
          src: [
            "node_modules/tesseract.js/dist/worker.min.js",
            "node_modules/tesseract.js-core/tesseract-core{,-simd,-relaxedsimd}-lstm.wasm.js",
          ],
          dest: "ocr",
          rename: { stripBase: true },
        },
        { src: "node_modules/@tesseract.js-data/tur/4.0.0_best_int/tur.traineddata.gz", dest: "ocr", rename: { stripBase: true } },
        {
          src: "node_modules/{fflate,pdf-lib,@pdf-lib/standard-fonts,@pdf-lib/upng,pako,tslib,utif,tesseract.js,tesseract.js-core,reamkit,fast-xml-parser,fast-xml-builder,strnum,path-expression-matcher,is-unsafe,anynum,xml-naming}/LICENSE*",
          dest: "licenses",
          rename: { stripBase: 1 },
        },
      ],
    }),
  ],
});
