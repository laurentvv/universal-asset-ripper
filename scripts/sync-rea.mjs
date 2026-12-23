#!/usr/bin/env node
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);

const UPSTREAM_URL = "https://github.com/morluto/rea.git";
// The repository root is derived from this script's location, never from process.cwd():
// running `node <repo>/scripts/sync-rea.mjs` from another directory must not overlay and
// purge a `rea/` folder that happens to sit in the caller's cwd (data loss).
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REA_DIR = path.join(REPO_ROOT, "rea");
const ZCODE_SKILLS_DIR = path.join(REPO_ROOT, ".zcode", "skills");
const AGENTS_SKILLS_DIR = path.join(REPO_ROOT, ".agents", "skills");

/**
 * Semver-aware descending comparison: 1.2.10 > 1.2.9 and a stable 1.2.3 ranks ABOVE its
 * pre-releases (1.2.3-rc.1), which localeCompare's numeric mode gets backwards.
 */
function compareVersionsDesc(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split("-");
    const nums = core.split(".").map((n) => parseInt(n, 10) || 0);
    return { nums, pre: pre ?? null };
  };
  const A = parse(a);
  const B = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((A.nums[i] ?? 0) !== (B.nums[i] ?? 0)) return (B.nums[i] ?? 0) - (A.nums[i] ?? 0);
  }
  // release > pre-release; among pre-releases, compare numerically by dot-separated parts
  if (A.pre === null && B.pre !== null) return -1;
  if (A.pre !== null && B.pre === null) return 1;
  if (A.pre === B.pre) return 0;
  const ap = A.pre.split(".");
  const bp = B.pre.split(".");
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const x = ap[i];
    const y = bp[i];
    if (x === undefined) return 1; // shorter pre-release sorts higher
    if (y === undefined) return -1;
    const xn = parseInt(x, 10);
    const yn = parseInt(y, 10);
    const bothNumeric = !Number.isNaN(xn) && !Number.isNaN(yn);
    if (bothNumeric && xn !== yn) return yn - xn;
    if (!bothNumeric) return String(y).localeCompare(String(x));
  }
  return 0;
}

function getLocalVersion() {
  const pkgPath = path.join(REA_DIR, "package.json");
  if (!fsSync.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fsSync.readFileSync(pkgPath, "utf8"));
    return pkg.version || null;
  } catch {
    return null;
  }
}

async function getRemoteTags() {
  const { stdout } = await exec("git", ["ls-remote", "--tags", "--refs", UPSTREAM_URL]);
  const tags = [];
  for (const line of stdout.trim().split("\n")) {
    if (!line.trim()) continue;
    const [sha, ref] = line.trim().split(/\s+/);
    const tagMatch = ref.replace("refs/tags/", "");
    // match rea-agents-X.Y.Z
    const verMatch = tagMatch.match(/^rea-agents-([0-9]+\.[0-9]+\.[0-9]+.*)$/);
    if (verMatch) {
      tags.push({ sha, tag: tagMatch, version: verMatch[1] });
    }
  }
  tags.sort((a, b) => compareVersionsDesc(a.version, b.version));
  return tags;
}

/**
 * HEAD sha of the upstream default branch. The version check only compares
 * release tags, so a main branch carrying unreleased work past the newest tag
 * is invisible — this probe surfaces that drift.
 */
async function getRemoteHead() {
  try {
    const { stdout } = await exec("git", ["ls-remote", UPSTREAM_URL, "HEAD"]);
    const sha = (stdout.trim().split("\n")[0] || "").split(/\s+/)[0] || "";
    return sha.length === 40 ? sha : null;
  } catch {
    return null; // network hiccup: drift stays unknown, never blocks the sync
  }
}

function printHeadDrift(latestTag, headSha) {
  if (!headSha || headSha === latestTag.sha) return;
  console.log(`[DRIFT] Upstream main has unreleased commits past the latest release: HEAD ${headSha.slice(0, 7)} vs ${latestTag.tag} ${latestTag.sha.slice(0, 7)}.`);
  console.log("        Releases-only syncs miss that work: skim the upstream CHANGELOG 'Unreleased' section (https://github.com/morluto/rea/blob/main/CHANGELOG.md) for anything worth porting.");
}

async function copyDir(src, dest, ignoreList = [".git", "node_modules", ".cache"]) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (ignoreList.includes(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath, ignoreList);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

/**
 * The copy above only overlays: files removed upstream would survive every
 * sync. Remove vendored files that the staged upstream tree no longer has.
 * "dist" is ignored too so a locally built runtime (git-ignored, built via
 * `npm run build:cached` inside rea/) survives syncs like node_modules does.
 * Returns the removed paths (relative to the vendored root).
 */
async function purgeStaleFiles(stagedDir, destDir, ignoreList = [".git", ".github", "node_modules", ".cache", "dist"]) {
  const stagedFiles = new Set();
  async function walkStaged(dir, rel = "") {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreList.includes(entry.name)) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walkStaged(path.join(dir, entry.name), relPath);
      } else {
        stagedFiles.add(relPath);
      }
    }
  }
  await walkStaged(stagedDir);

  const removed = [];
  async function walkDest(dir, rel = "") {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreList.includes(entry.name)) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const destPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkDest(destPath, relPath);
      } else if (!stagedFiles.has(relPath)) {
        await fs.rm(destPath, { force: true });
        removed.push(relPath);
      }
    }
  }
  await walkDest(destDir);
  return removed;
}

/** Recursively delete directories left empty by the purge (ignored dirs skipped). */
async function pruneEmptyDirs(dir, ignoreList = [".git", ".github", "node_modules", ".cache", "dist"]) {
  let pruned = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (ignoreList.includes(entry.name) || !entry.isDirectory()) continue;
    const child = path.join(dir, entry.name);
    pruned += await pruneEmptyDirs(child, ignoreList);
    if ((await fs.readdir(child)).length === 0) {
      await fs.rmdir(child);
      pruned += 1;
    }
  }
  return pruned;
}

async function syncSkills(sourceSkillsDir) {
  if (!fsSync.existsSync(sourceSkillsDir)) return [];
  const entries = await fs.readdir(sourceSkillsDir, { withFileTypes: true });
  const synced = [];
  const ignoreList = [".git", ".github", "node_modules", ".cache"];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillSrc = path.join(sourceSkillsDir, entry.name);
    // Copy to .zcode/skills (tracked home; new files under the git-ignored .zcode/
    // root must be force-added at commit time)
    const zcodeDest = path.join(ZCODE_SKILLS_DIR, entry.name);
    await copyDir(skillSrc, zcodeDest, ignoreList);

    // Copy to .agents/skills if the folder exists (agent-local state, git-ignored by design)
    if (fsSync.existsSync(AGENTS_SKILLS_DIR)) {
      const agentsDest = path.join(AGENTS_SKILLS_DIR, entry.name);
      await copyDir(skillSrc, agentsDest, ignoreList);
    } else {
      console.log(`  (skipping .agents/skills copy: ${AGENTS_SKILLS_DIR} does not exist)`);
    }
    synced.push(entry.name);
  }
  return synced;
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const force = args.includes("--force");
  const refIndex = args.indexOf("--ref");
  const requestedRef = refIndex >= 0 ? args[refIndex + 1] : null;

  console.log("==> REA Upstream Sync Utility");

  // Safety guard before any write: the vendored tree must exist where we are about to
  // overlay and purge — this script deletes files inside REA_DIR.
  if (!fsSync.existsSync(path.join(REA_DIR, "package.json"))) {
    console.error(`\n[ERROR] No vendored rea/ tree found at ${REA_DIR} (rea/package.json missing).`);
    console.error("Refusing to run the sync: the purge step would delete into the wrong folder.");
    process.exit(1);
  }

  const localVer = getLocalVersion();
  console.log(`Local vendored REA version : ${localVer || "not installed"}`);

  console.log(`Fetching tags from ${UPSTREAM_URL}...`);
  const tags = await getRemoteTags();
  if (tags.length === 0) {
    throw new Error("No release tags found in upstream repository.");
  }

  const latestTag = tags[0];
  console.log(`Latest upstream release    : ${latestTag.version} (${latestTag.tag}, sha: ${latestTag.sha.slice(0, 7)})`);
  const headSha = await getRemoteHead();
  printHeadDrift(latestTag, headSha);

  const targetTag = requestedRef ? requestedRef : latestTag.tag;
  const targetVer = requestedRef ? requestedRef.replace(/^rea-agents-/, "") : latestTag.version;

  if (checkOnly) {
    const order = localVer && compareVersionsDesc(localVer, latestTag.version);
    if (localVer === latestTag.version) {
      console.log("\n[OK] Up-to-date: Local vendored REA matches the latest upstream release.");
    } else if (order !== null && order < 0) {
      // localVer ranks ABOVE the newest upstream tag: a downgrade suggestion would be a lie
      console.log(`\n[OK] Local vendored REA (${localVer}) is newer than the latest upstream release (${latestTag.version}).`);
    } else {
      console.log(`\n[UPDATE AVAILABLE] A newer version is available: ${localVer} -> ${latestTag.version}`);
      console.log("Run 'npm run sync:rea' to perform the update.");
    }
    return;
  }

  if (localVer === targetVer && !force) {
    console.log(`\n[OK] Local REA is already at version ${targetVer}. (Use --force to re-sync)`);
    return;
  }

  console.log(`\n==> Syncing REA to ref: ${targetTag}...`);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rea-sync-"));

  try {
    console.log(`Cloning shallowly into temporary staging area...`);
    await exec("git", ["clone", "--depth", "1", "--branch", targetTag, UPSTREAM_URL, tmpDir]);

    console.log(`Syncing files to ./rea...`);
    // Never vendor upstream CI machinery (.github workflows/actions): GitHub only
    // runs the repository-root .github/, so these files are inert here and stay
    // out of the tree on every sync.
    await copyDir(tmpDir, REA_DIR, [".git", ".github", "node_modules", ".cache"]);
    const stale = await purgeStaleFiles(tmpDir, REA_DIR);
    if (stale.length > 0) {
      console.log(`Purged ${stale.length} stale file(s) removed upstream.`);
    }
    const pruned = await pruneEmptyDirs(REA_DIR);
    if (pruned > 0) {
      console.log(`Pruned ${pruned} empty directorie(s).`);
    }

    console.log(`Syncing agent skills to .zcode/skills/ and .agents/skills/...`);
    const upstreamSkills = path.join(tmpDir, ".agents", "skills");
    const syncedSkills = await syncSkills(upstreamSkills);
    console.log(`Synced ${syncedSkills.length} skills: ${syncedSkills.join(", ")}`);

    const newVer = getLocalVersion();
    console.log(`\n[SUCCESS] Successfully synced REA to version ${newVer}!`);
    console.log("Next steps:");
    console.log("  1. Run 'npm test' and 'npm run lint' to verify parent project compatibility.");
    console.log("  2. If building native local runtime, run: (cd rea && npm ci && npm run build:cached).");
    console.log("  3. Commit the changes to your branch.");
  } finally {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore tmp cleanup error
    }
  }
}

main().catch((err) => {
  console.error("\n[ERROR] Sync failed:", err.message);
  process.exit(1);
});
