import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function buildBundle(opts) {
  const outdir = path.join(root, "dist", opts.name);
  fs.mkdirSync(outdir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(root, opts.entry)],
    outfile: path.join(outdir, opts.outfile),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    sourcemap: true,
  });

  fs.copyFileSync(
    path.join(root, opts.html),
    path.join(outdir, "index.html"),
  );
  fs.copyFileSync(path.join(root, opts.css), path.join(outdir, opts.cssName));
  if (opts.faviconDir) {
    for (const name of [
      "favicon.svg",
      "favicon.ico",
      "favicon-32.png",
      "apple-touch-icon.png",
    ]) {
      const from = path.join(root, opts.faviconDir, name);
      if (fs.existsSync(from)) {
        fs.copyFileSync(from, path.join(outdir, name));
      }
    }
  }

  console.log(`${opts.name} built → dist/${opts.name}`);
}

await buildBundle({
  name: "board",
  entry: "src/board/main.ts",
  outfile: "board.js",
  html: "src/board/index.html",
  css: "src/board/board.css",
  cssName: "board.css",
});

await buildBundle({
  name: "foh",
  entry: "src/foh/main.ts",
  outfile: "foh.js",
  html: "src/foh/index.html",
  css: "src/foh/foh.css",
  cssName: "foh.css",
  faviconDir: "src/foh",
});
