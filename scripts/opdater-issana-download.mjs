#!/usr/bin/env node
// Henter den aktuelle ISSANA MCP-download fra repoets GitHub-releases og skriver src/data/issana-download.json.
// Boksen «Aktuel download» på siden ISSANA MCP Revit læser version, dato, link, størrelse og SHA-256 derfra.
//
//   node scripts/opdater-issana-download.mjs                          nyeste release med tagget issana-mcp-vX.Y.Z og en installer-EXE
//   node scripts/opdater-issana-download.mjs --tag issana-mcp-v3.17.2  netop denne release
//   node scripts/opdater-issana-download.mjs --wait                   vent op til 10 min., hvis EXE'en endnu ikke er lagt op
//   node scripts/opdater-issana-download.mjs --dry-run                skriv intet, vis kun resultatet
//
// GITHUB_TOKEN bruges, hvis den er sat (i GitHub Actions); repoet er offentligt, så det virker også uden.
// Filen skrives kun, når version, link, størrelse eller SHA-256 er ændret.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = process.env.GITHUB_REPOSITORY ?? "Elprofessor1990/Elprofessor-buildlab";
const TAG_RE = /^issana-mcp-v(\d+\.\d+\.\d+)$/;
const ASSET_RE = /^ISSANA-MCP-Installer.*\.exe$/i;
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "data", "issana-download.json");

const args = process.argv.slice(2);
const tagArg = args.includes("--tag") ? args[args.indexOf("--tag") + 1] : null;
const wait = args.includes("--wait");
const dryRun = args.includes("--dry-run");
if (tagArg !== null && !TAG_RE.test(tagArg ?? "")) {
  console.error(`Fejl: tagget skal have formen issana-mcp-vX.Y.Z, fik «${tagArg}»`);
  process.exit(1);
}

const headers = { Accept: "application/vnd.github+json", "User-Agent": "buildlab-issana-download" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function api(path) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status} ${res.statusText}`);
  return res.json();
}

const installerAsset = release => release.assets.find(a => ASSET_RE.test(a.name) && a.state === "uploaded");

async function findRelease() {
  if (tagArg) return api(`/releases/tags/${tagArg}`);
  const releases = await api("/releases?per_page=100");
  return releases
    .filter(r => !r.draft && TAG_RE.test(r.tag_name) && installerAsset(r))
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
}

async function sha256Of(asset) {
  if (asset.digest?.startsWith("sha256:")) return asset.digest.slice("sha256:".length);
  // Ældre assets har ingen digest i API'et: hent filen og regn selv.
  console.log(`Henter ${asset.name} for at regne SHA-256 ...`);
  const res = await fetch(asset.browser_download_url, { headers: { "User-Agent": headers["User-Agent"] } });
  if (!res.ok) throw new Error(`download ${asset.name}: ${res.status}`);
  const hash = createHash("sha256");
  for await (const chunk of res.body) hash.update(chunk);
  return hash.digest("hex");
}

const dkDate = iso => new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Copenhagen" }).format(new Date(iso));
const isoDate = iso => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Copenhagen" }).format(new Date(iso));

let release;
let asset;
for (let attempt = 1; ; attempt++) {
  release = await findRelease();
  asset = release && installerAsset(release);
  if (asset || !wait || attempt >= 20) break;
  console.log(`Ingen installer-EXE endnu (forsøg ${attempt}); venter 30 s ...`);
  await new Promise(r => setTimeout(r, 30_000));
}
if (!release) {
  console.error(tagArg ? `Fejl: releasen ${tagArg} findes ikke i ${REPO}.` : "Fejl: fandt ingen release med tagget issana-mcp-vX.Y.Z og en installer-EXE.");
  process.exit(1);
}
if (!asset) {
  console.error(`Fejl: releasen ${release.tag_name} har ingen fil ISSANA-MCP-Installer*.exe.`);
  process.exit(1);
}
if (release.draft) {
  console.error(`Fejl: releasen ${release.tag_name} er en kladde og kan ikke hentes af besøgende.`);
  process.exit(1);
}

const version = release.tag_name.match(TAG_RE)[1];
const now = new Date().toISOString();
const next = {
  version,
  programVersion: version,
  tag: release.tag_name,
  name: release.name,
  prerelease: release.prerelease,
  releaseDate: dkDate(release.published_at),
  releaseDateIso: isoDate(release.published_at),
  filename: asset.name,
  bytes: asset.size,
  sha256: await sha256Of(asset),
  download: asset.browser_download_url,
  release: release.html_url,
  checked: dkDate(now),
  checkedIso: isoDate(now),
};

const current = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
const withoutChecked = o => o && JSON.stringify({ ...o, checked: undefined, checkedIso: undefined });
console.log(JSON.stringify(next, null, 2));
if (current && withoutChecked(current) === withoutChecked(next)) {
  console.log(`\nUændret: ${out} viser allerede ${release.tag_name}.`);
} else if (dryRun) {
  console.log(`\n--dry-run: ${out} er ikke skrevet (${current?.version ?? "ingen"} -> ${version}).`);
} else {
  writeFileSync(out, JSON.stringify(next, null, 2) + "\n", "utf8");
  console.log(`\nSkrevet: ${out} (${current?.version ?? "ingen"} -> ${version}).`);
}
