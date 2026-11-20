// Bundles src/ into the plugin folder. `node build.mjs --watch` rebuilds on save.
import * as esbuild from "esbuild";
import { writeFileSync, mkdirSync } from "fs";

const OUT = "com.skrunk.rigcontrol.sdPlugin/bin";
// git doesn't track empty dirs, so bin/ may not exist on a fresh checkout.
mkdirSync(OUT, { recursive: true });
const opts = {
  entryPoints: ["src/plugin.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: `${OUT}/plugin.js`,
  sourcemap: process.argv.includes("--watch") ? "inline" : false,
  logLevel: "info",
  // Some of the SDK's dependencies (ws) are CommonJS and call require();
  // an ESM bundle has no require unless we make one.
  banner: { js: 'import { createRequire as __cr } from "module"; const require = __cr(import.meta.url);' },
};
writeFileSync(`${OUT}/package.json`, JSON.stringify({ type: "module" }) + "\n");
if (process.argv.includes("--watch")) await (await esbuild.context(opts)).watch();
else await esbuild.build(opts);
