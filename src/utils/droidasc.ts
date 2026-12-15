import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runTool } from "./exec.js";

/**
 * Droid ASC (`droidasc`, MG1937/ASC, Apache-2.0) — zero-index Android
 * decompiler designed for agents; live-evaluated 2026-12-15 on a real
 * R8-obfuscated APK (docs/ecosystem-catalog.md §A.8): sub-second xref and
 * point decompiles, no JVM warm-up, no disk cache. This module is the fast
 * xref lane beside the jadx bridge (which stays for whole-tree export).
 *
 * findrefs output is pipe-delimited: `<dex> | <class>-><method> | matched=(…)`.
 */

const EXE_NAMES = process.platform === "win32" ? ["droidasc.exe", "droidasc.cmd", "droidasc"] : ["droidasc"];

export async function findDroidasc(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const candidates: string[] = [];
  const configured = env.DROIDASC_COMMAND?.trim();
  if (configured) {
    candidates.push(configured);
    for (const name of EXE_NAMES) candidates.push(path.join(configured, name));
  }
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(path.delimiter).filter((d) => d.length > 0)) {
    for (const name of EXE_NAMES) candidates.push(path.join(dir, name));
  }
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function droidascVersion(executable: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await runTool(executable, ["--version"], { timeoutMs: 15000 });
    const line = (stdout || stderr).trim().split(/\r?\n/)[0];
    return line && line.length > 0 ? line : undefined;
  } catch {
    return undefined;
  }
}

export type DroidascRefKind = "string" | "type" | "extends" | "impl" | "method" | "field";

export interface DroidascRef {
  dex: string;
  target: string;
  matched: string;
}

export interface DroidascRunOptions {
  threads?: number;
  timeoutMs?: number;
}

export async function droidascFindRefs(
  executable: string,
  apkPath: string,
  kind: DroidascRefKind,
  query: string,
  options: DroidascRunOptions = {}
): Promise<DroidascRef[]> {
  const args = ["findrefs"];
  if (options.threads) args.push("--threads", String(options.threads));
  args.push(apkPath, kind, query);
  const { stdout } = await runTool(executable, args, { timeoutMs: options.timeoutMs });
  return parseDroidascRefs(stdout);
}

export function parseDroidascRefs(output: string): DroidascRef[] {
  const refs: DroidascRef[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 2) continue;
    // reconstruct with the canonical " | " separator; a payload containing a
    // bare "|" would be re-spaced (cosmetic only — the tool always emits " | ")
    const matchedPart = parts.length >= 3 ? parts.slice(2).join(" | ").replace(/^matched=/, "").trim() : "";
    const matched = matchedPart.replace(/^\(/, "").replace(/\)$/, "");
    refs.push({ dex: parts[0], target: parts[1], matched });
  }
  return refs;
}

export async function droidascGetManifest(executable: string, apkPath: string, timeoutMs?: number): Promise<string> {
  const { stdout } = await runTool(executable, ["getmanifest", apkPath], { timeoutMs });
  return stdout;
}

export async function droidascGetClass(
  executable: string,
  apkPath: string,
  className: string,
  timeoutMs?: number
): Promise<string> {
  const { stdout } = await runTool(executable, ["getclass", apkPath, className], { timeoutMs });
  return stdout;
}

export async function droidascListClasses(executable: string, apkPath: string, timeoutMs?: number): Promise<string[]> {
  const { stdout } = await runTool(executable, ["listclass", apkPath], { timeoutMs });
  return stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
}
