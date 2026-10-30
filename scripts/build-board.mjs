import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "dist", "board");

fs.mkdirSync(outdir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src/board/main.ts")],
  outfile: path.join(outdir, "board.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  sourcemap: true,
});

fs.copyFileSync(
  path.join(root, "src/board/index.html"),
  path.join(outdir, "index.html"),
);
fs.copyFileSync(
  path.join(root, "src/board/board.css"),
  path.join(outdir, "board.css"),
);

console.log("board built → dist/board");
