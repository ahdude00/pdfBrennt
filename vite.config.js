import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

export default defineConfig({
  base: "./",
  // The TIFF decoder and the Word engine are only reached through dynamic imports in the worker.
  // Pre-bundle them so the dev server does not reload the page the first time they are used.
  optimizeDeps: { include: ["utif", "reamkit"] },
  // Lets the worker load the Word engine separately, when it is needed.
  worker: { format: "es" },
  plugins: [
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
          src: "node_modules/{fflate,pdf-lib,@pdf-lib/standard-fonts,@pdf-lib/upng,pako,tslib,utif,reamkit,fast-xml-parser,fast-xml-builder,strnum,path-expression-matcher,is-unsafe,anynum,xml-naming}/LICENSE*",
          dest: "licenses",
          rename: { stripBase: 1 },
        },
      ],
    }),
  ],
});
