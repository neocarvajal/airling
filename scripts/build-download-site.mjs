import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repository = "neocarvajal/airling";
const siteDir = path.resolve(process.argv[2] ?? "_site");
const manifestPath = path.resolve("docs/downloads/versions.json");

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function compareVersions(a, b) {
  const aa = a.split(".").map(Number);
  const bb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (aa[i] !== bb[i]) return bb[i] - aa[i];
  }
  return 0;
}

function formatBytes(bytes) {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function pageShell({ title, description, depth, content }) {
  const root = depth === 1 ? "../" : "../../";
  const css = depth === 1 ? "../assets/site.css" : "../../assets/site.css";
  const home = depth === 1 ? "../" : "../../";
  const downloads = depth === 1 ? "./" : "../";
  const support = depth === 1 ? "../support/" : "../../support/";
  const license = depth === 1 ? "../license/" : "../../license/";
  const privacy = depth === 1 ? "../privacy/" : "../../privacy/";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0b0d10">
  <meta name="description" content="${escapeHtml(description)}">
  <title>${escapeHtml(title)} — Airling</title>
  <link rel="icon" type="image/png" href="${root}airling-logo.png">
  <link rel="apple-touch-icon" href="${root}airling-logo.png">
  <link rel="stylesheet" href="${css}">
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="wrap nav">
      <a class="brand" href="${home}" aria-label="Airling home"><img src="${root}airling-logo.png" alt="">airling</a>
      <nav class="nav-links" aria-label="Main navigation">
        <a href="${downloads}" aria-current="page">Downloads</a>
        <a href="${support}">Support</a>
        <a class="nav-cta" href="https://github.com/${repository}/releases">Release notes ↗</a>
      </nav>
    </div>
  </header>
  <main id="main">${content}</main>
  <footer class="site-footer">
    <div class="wrap footer-inner">
      <a class="brand" href="${home}"><img src="${root}airling-logo.png" alt="">airling</a>
      <div class="footer-links">
        <a href="${home}">Home</a><a href="${downloads}">Downloads</a><a href="${support}">Support</a>
        <a href="${license}">License</a><a href="${privacy}">Privacy</a>
        <a href="https://github.com/${repository}">GitHub</a>
      </div>
      <span>© 2026 Airling. Files move naturally.</span>
    </div>
  </footer>
</body>
</html>
`;
}

if (!fs.existsSync(manifestPath)) fail("Missing docs/downloads/versions.json.");
const versions = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
if (!Array.isArray(versions) || versions.length === 0) {
  fail("The download keep-list is empty. Add at least one version to docs/downloads/versions.json.");
}
for (const version of versions) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    fail(`Invalid version in docs/downloads/versions.json: ${version}`);
  }
}

const ordered = [...new Set(versions)].sort(compareVersions);
const downloadsRoot = path.join(siteDir, "downloads");
fs.rmSync(downloadsRoot, { recursive: true, force: true });
fs.mkdirSync(downloadsRoot, { recursive: true });

const published = [];
for (const version of ordered) {
  const tag = `v${version}`;
  const versionDir = path.join(downloadsRoot, version);
  fs.mkdirSync(versionDir, { recursive: true });

  const exeName = `Airling_${version}_x64-setup.exe`;
  const apkName = `Airling_${version}.apk`;
  console.log(`Downloading release assets for ${tag}...`);
  execFileSync("gh", [
    "release", "download", tag, "--repo", repository,
    "--pattern", exeName, "--pattern", apkName, "--dir", versionDir,
  ], { stdio: "inherit", env: process.env });

  const exePath = path.join(versionDir, exeName);
  const apkPath = path.join(versionDir, apkName);
  for (const file of [exePath, apkPath]) {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      fail(`Release ${tag} is missing the required asset ${path.basename(file)}.`);
    }
  }

  const assets = [
    { name: exeName, label: "Windows installer", platform: "WINDOWS / X64", kind: "EXE", file: exePath },
    { name: apkName, label: "Android application", platform: "ANDROID", kind: "APK", file: apkPath },
  ];
  for (const asset of assets) {
    asset.size = fs.statSync(asset.file).size;
    asset.digest = sha256(asset.file);
  }

  const cards = assets.map((asset) => `
        <article class="feature">
          <div class="feature-index">${asset.platform}</div>
          <h3>${asset.label}</h3>
          <p>${asset.kind} · ${formatBytes(asset.size)}</p>
          <p style="overflow-wrap:anywhere;font-size:11px">SHA-256: ${asset.digest}</p>
          <a class="button primary" href="./${asset.name}" download>Download ${asset.kind}</a>
        </article>`).join("");

  const versionContent = `
    <section class="page-hero">
      <div class="wrap">
        <div class="eyebrow">Downloads / Version ${version}</div>
        <h1>Airling ${version}.</h1>
        <p class="lead">Choose the installer for your device. These files are served directly from the official Airling website.</p>
      </div>
    </section>
    <section class="section">
      <div class="wrap">
        <div class="feature-grid">${cards}
        </div>
        <p class="muted" style="margin-top:28px;font-size:13px">For release notes and changes, see the <a href="https://github.com/${repository}/releases/tag/${tag}" style="color:var(--cyan);text-decoration:underline">GitHub release for ${tag}</a>.</p>
        <a class="button" href="../">← All downloads</a>
      </div>
    </section>`;

  fs.writeFileSync(
    path.join(versionDir, "index.html"),
    pageShell({
      title: `Downloads ${version}`,
      description: `Download Airling ${version} for Windows x64 or Android.`,
      depth: 2,
      content: versionContent,
    }),
  );
  published.push({ version, assets });
}

const versionCards = published.map(({ version, assets }, index) => {
  const total = assets.reduce((sum, asset) => sum + asset.size, 0);
  const latest = index === 0 ? '<span class="feature-index">LATEST VERSION</span>' : '<span class="feature-index">PREVIOUS RELEASE</span>';
  return `
        <article class="feature">
          ${latest}
          <h3>Airling ${version}</h3>
          <p>Windows x64 + Android · ${formatBytes(total)} total</p>
          <a class="button primary" href="./${version}/">View downloads</a>
        </article>`;
}).join("");

const rootContent = `
    <section class="page-hero">
      <div class="wrap">
        <div class="eyebrow">Official downloads</div>
        <h1>Move files.<br><span>Move freely.</span></h1>
        <p class="lead">Download Airling for Windows and Android. Choose a release below to get the matching version for your devices.</p>
      </div>
    </section>
    <section class="section">
      <div class="wrap">
        <div class="section-head">
          <div><div class="eyebrow">Available releases</div><h2>Choose your version.</h2></div>
          <p>For the best experience, install the same Airling version on Windows and Android.</p>
        </div>
        <div class="feature-grid">${versionCards}
        </div>
      </div>
    </section>`;

fs.writeFileSync(
  path.join(downloadsRoot, "index.html"),
  pageShell({
    title: "Downloads",
    description: "Official Airling downloads for Windows x64 and Android.",
    depth: 1,
    content: rootContent,
  }),
);

console.log(`Prepared ${published.length} Airling release(s) in ${downloadsRoot}.`);
