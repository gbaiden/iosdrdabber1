// Assembles the switch.skrunk.org web root:
//
//   <out>/              the homepage (site/), with the FAQ and changelog filled in
//   <out>/app/          the web app (the vite build in dist/)
//
//   node scripts/site.mjs [outDir]     defaults to dist-site/; builds dist/ first
//
// release.mjs and build.mjs call assembleWeb() after their vite build, so a
// web release folder (testing/<v>/ or release/<v>/) is laid out exactly like
// the server: upload its contents to the web root.
//
// The native apps (APK, iPhone, desktop) are unaffected: they package dist/
// on its own, at their root.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { execSync } from "child_process";
import { join, resolve } from "path";
import { pathToFileURL } from "url";

const ROOT = resolve(import.meta.dirname, "..");
const SITE = join(ROOT, "site");
const ORIGIN = "https://switch.skrunk.org";

// Files in site/ that are templates or sources, not served as they are.
const NOT_COPIED = new Set(["index.html", "faq.json", "api-body.html"]);
// Shared with the app's public/ folder; the homepage needs them at the root too.
const FROM_PUBLIC = ["pfp.webp", "og-image.png", "og-banner.jpg"];

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Answer HTML -> plain text, for the structured data search engines and AIs read. */
const toText = (html) =>
  html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

function faqParts() {
  const faq = JSON.parse(readFileSync(join(SITE, "faq.json"), "utf-8"));
  const html = faq
    .map((f) => `        <details id="faq-${f.id}"><summary>${escapeHtml(f.q)}</summary><p class="a">${f.a}</p></details>`)
    .join("\n");
  const jsonld = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: toText(f.a) },
    })),
  };
  return { html, jsonld, faq };
}

function softwareJsonld() {
  // "Thing", not "Product": a Product makes Google expect a price or reviews,
  // and these are the rigs the app works with, not something sold here.
  const rig = (name) => ({ "@type": "Thing", name, description: `${name} electronic dab rig (e-rig) made by Dr. Dabber` });
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Skrunk's Dr Dabber Switch Controller",
    alternateName: [
      "Skrunk Switch Controller",
      "Dr Dabber Switch 2 app",
      "Dr Dabber Switch Go app",
      "Switch 2 e-rig controller",
    ],
    description:
      "Free, unofficial Bluetooth controller app for the Dr Dabber Switch 2 and Dr Dabber Switch Go e-rigs (not the Nintendo Switch 2). Custom heat curves, five profiles, lights, Advanced Stealth, stats and optional Social, on Android, iPhone, Windows, Mac, Linux and the web.",
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Android, iOS, Windows, macOS, Linux, Web",
    featureList: [
      "Apps for Android, iPhone, Windows, Mac and Linux, plus a web app",
      "Custom heat curve editor with up to 6 points, shape lock and timing stretch",
      "Share or import a single profile with a short code",
      "Connects faster, and reconnects on its own when the rig turns on",
      "Advanced Stealth: the rig's lights stay off until it's heating",
      "Optional Social tab with friends, leaderboards and copying friends' profiles",
      "No account, no tracking, no ads",
      "Never updates or changes the rig's firmware",
    ],
    about: [rig("Dr. Dabber Switch 2"), rig("Dr. Dabber Switch Go")],
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    url: `${ORIGIN}/`,
    author: { "@type": "Person", name: "Skrunkle" },
  };
}

/** A small Markdown subset (#, ##, ###, -, nested -, paragraphs, **bold**, `code`) -> HTML. */
function markdown(md) {
  const inline = (s) =>
    escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  let depth = 0;
  const closeLists = (to) => { while (depth > to) { out.push("</li></ul>"); depth--; } };
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } };
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    const li = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (h) {
      flush(); closeLists(0);
      const level = h[1].length;
      const id = level === 2 ? ` id="v${h[2].replace(/[^0-9.]/g, "")}"` : "";
      out.push(`<h${level}${id}>${inline(h[2])}</h${level}>`);
    } else if (li) {
      flush();
      const want = Math.floor(li[1].length / 2) + 1;
      if (want > depth) { while (depth < want) { out.push("<ul><li>"); depth++; } }
      else { closeLists(want); out.push("</li><li>"); }
      out.push(inline(li[2]));
    } else if (!line.trim()) {
      flush(); closeLists(0);
    } else if (depth > 0 && /^\s+/.test(raw)) {
      out.push(" " + inline(line.trim()));
    } else {
      closeLists(0); para.push(line.trim());
    }
  }
  flush(); closeLists(0);
  return out.join("\n");
}

function changelogPage(indexHtml) {
  const md = readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8").replace(/^# Changelog\s*/, "");
  // Same head and styles as the homepage, so it looks like part of the site.
  const head = indexHtml.slice(0, indexHtml.indexOf('<link rel="preload"'));
  const style = indexHtml.match(/<style>[\s\S]*?<\/style>/)[0];
  return `${head
    .replace(/<title>.*<\/title>/, "<title>Changelog: Skrunk's Dr Dabber Switch Controller</title>")
    .replace(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${ORIGIN}/changelog">`)
    .replace(/<meta name="description"[^>]*>/, '<meta name="description" content="Every version of Skrunk\'s Dr Dabber Switch Controller, the free app for the Dr Dabber Switch 2 and Switch Go, and what changed in it.">')}
<link rel="preload" href="/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
${style}
<style>
.log{max-width:760px;margin:30px 0 100px}
.log h1{font-size:44px;margin:0 0 30px}
.log h2{font-size:28px;letter-spacing:-.02em;margin:56px 0 6px;padding-top:24px;border-top:1px solid var(--line)}
.log h3{font-size:15px;color:var(--lav);font-weight:600;margin:22px 0 6px}
.log p,.log li{color:var(--body);font-size:16px;line-height:1.6}
.log ul{padding-left:20px;margin:6px 0}
@media (max-width:720px){.log h1{font-size:34px}}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="brand" href="/"><img src="/pfp.webp" alt="" width="28" height="28">Skrunk Switch Controller</a>
    <nav aria-label="Main"><a href="/#download">Download</a><a href="/#faq">FAQ</a><a href="/changelog">Changelog</a></nav>
  </header>
  <main class="log">
    <h1>Changelog</h1>
${markdown(md)}
  </main>
</div>
</body>
</html>
`;
}

/** The remote control API docs, at /api. Body is hand-written HTML in
 *  site/api-body.html; this wraps it in the homepage's head and styles. */
function apiPage(indexHtml) {
  const body = readFileSync(join(SITE, "api-body.html"), "utf-8");
  const head = indexHtml.slice(0, indexHtml.indexOf('<link rel="preload"'));
  const style = indexHtml.match(/<style>[\s\S]*?<\/style>/)[0];
  return `${head
    .replace(/<title>.*<\/title>/, "<title>Remote control API: Skrunk's Dr Dabber Switch Controller</title>")
    .replace(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${ORIGIN}/api">`)
    .replace(/<meta name="description"[^>]*>/, '<meta name="description" content="Control your own Dr Dabber Switch 2 or Switch Go from a script, Home Assistant or OBS with the remote control API in Skrunk\'s Dr Dabber Switch Controller.">')}
<link rel="preload" href="/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
${style}
<style>
.doc{max-width:800px;margin:30px 0 100px}
.doc h1{font-size:44px;margin:0 0 10px}
.doc .lede-s{font-size:19px;color:var(--body);margin:0 0 24px;line-height:1.55}
.doc h2{font-size:26px;letter-spacing:-.02em;margin:52px 0 10px;padding-top:24px;border-top:1px solid var(--line)}
.doc h3{font-size:16px;color:var(--lav);font-weight:600;margin:26px 0 8px}
.doc p,.doc li{color:var(--body);font-size:16px;line-height:1.6}
.doc ul,.doc ol{padding-left:22px;margin:8px 0}
.doc li{margin:4px 0}
.doc strong{color:var(--ink)}
.doc a{color:var(--lav)}
.doc code{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.88em;background:var(--raised);padding:1px 5px;border-radius:5px;color:var(--ink)}
.doc pre{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:13px;line-height:1.55;background:#0a0c11;border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow-x:auto;color:var(--ink);margin:10px 0 14px}
.doc table{width:100%;border-collapse:collapse;margin:10px 0 16px;font-size:15px}
.doc th{text-align:left;color:var(--soft);font-weight:600;font-size:13px;padding:8px 10px;border-bottom:1px solid var(--line)}
.doc td{color:var(--body);padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
.doc td:first-child{white-space:nowrap}
.doc .warn{border:1px solid rgba(248,113,113,.4);background:rgba(248,113,113,.07);border-radius:12px;padding:4px 16px;margin:20px 0}
@media (max-width:720px){
  .doc h1{font-size:34px}
  .doc table{font-size:14px;display:block;overflow-x:auto}
  .doc td:first-child{white-space:normal}
}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="brand" href="/"><img src="/pfp.webp" alt="" width="28" height="28">Skrunk Switch Controller</a>
    <nav aria-label="Main"><a href="/#download">Download</a><a href="/#faq">FAQ</a><a href="/changelog">Changelog</a></nav>
  </header>
  <main class="doc">
${body}
  </main>
</div>
</body>
</html>
`;
}

function copyDir(from, to, skip = new Set()) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (skip.has(name)) continue;
    cpSync(join(from, name), join(to, name), { recursive: true });
  }
}

/** Lays out the web root in outDir from site/ and an app build in distDir. */
export function assembleWeb(distDir, outDir) {
  if (!existsSync(join(distDir, "index.html"))) throw new Error(`${distDir} has no app build in it`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  copyDir(SITE, outDir, NOT_COPIED);
  for (const f of FROM_PUBLIC) cpSync(join(ROOT, "public", f), join(outDir, f));

  const { html: faqHtml, jsonld } = faqParts();
  // This release's download links, written into the page so every button
  // works without JavaScript or the update server; the page swaps in newer
  // ones from the live feeds when it can.
  const latest = JSON.parse(readFileSync(join(ROOT, "dist-updates", "latest.json"), "utf-8"));
  const v = latest.versionName;
  const desk = `https://update.skrunk.org/desktop/skrunkcontroller-v${v}`;
  const links = {
    VERSION: v,
    APK_URL: latest.apkUrl,
    WIN_URL: `${desk}-windows-setup.exe`,
    MAC_URL: `${desk}-macos.dmg`,
    LINUX_URL: `${desk}-linux.flatpak`,
    IPA_URL: `https://update.skrunk.org/ios/skrunkcontrollerv${v}.ipa`,
  };
  const fill = (s) => {
    for (const [k, val] of Object.entries(links)) s = s.split(`{{${k}}}`).join(escapeHtml(val));
    return s;
  };
  const template = readFileSync(join(SITE, "index.html"), "utf-8");
  const index = fill(template)
    .replace("{{FAQ_HTML}}", () => fill(faqHtml))
    .replace("{{FAQ_JSONLD}}", JSON.stringify(jsonld, null, 2))
    .replace("{{SOFTWARE_JSONLD}}", JSON.stringify(softwareJsonld(), null, 2));
  if (index.includes("{{")) throw new Error("site/index.html has a placeholder left over");
  writeFileSync(join(outDir, "index.html"), index);
  writeFileSync(join(outDir, "changelog.html"), changelogPage(index));
  writeFileSync(join(outDir, "api.html"), apiPage(index));

  copyDir(distDir, join(outDir, "app"));
  return outDir;
}

// CLI: build the app and assemble dist-site/ (or the folder given).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const out = resolve(outArg || join(ROOT, "dist-site"));
  if (!process.argv.includes("--no-build")) execSync("npx tsc -b && npx vite build", { stdio: "inherit", cwd: ROOT });
  assembleWeb(join(ROOT, "dist"), out);
  console.log(`web root -> ${out}  (homepage at /, app at /app/)`);
}
