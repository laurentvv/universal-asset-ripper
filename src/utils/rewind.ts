import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runTool } from "./exec.js";

const REWIND_EXE = process.platform === "win32" ? "rewind.exe" : "rewind";

/**
 * Rewind (ratman-bit/Rewind-IL2CPP-Decompiler, Apache-2.0) — Unity IL2CPP
 * decompiler that rebuilds .NET assemblies with recovered method bodies.
 * CLI surface live-evaluated 2026-12-15 (docs/ecosystem-catalog.md §A.8):
 *   rewind decompile <input> [-o <dir>]   -> assemblies/ + src/ + recovery-report.tsv
 *   exit 0 ok · 1 input error · 2 usage · 3 non-standard (protected) format
 *
 * Discovery (env-driven, no machine paths hardcoded):
 *   REWIND_COMMAND  path to the executable (file or folder containing it)
 *   REWIND_HOME     installation folder; `<REWIND_HOME>/current/rewind(.exe)`
 *                   is the portable-zip layout, plain `rewind(.exe)` also tried
 *   PATH            last resort
 */
export async function findRewind(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const candidates: string[] = [];
  const configured = env.REWIND_COMMAND?.trim();
  if (configured) {
    candidates.push(configured);
    candidates.push(path.join(configured, REWIND_EXE));
  }
  const home = env.REWIND_HOME?.trim();
  if (home) {
    candidates.push(path.join(home, "current", REWIND_EXE));
    candidates.push(path.join(home, REWIND_EXE));
  }
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(path.delimiter).filter((d) => d.length > 0)) {
    candidates.push(path.join(dir, REWIND_EXE));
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

export async function rewindVersion(executable: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await runTool(executable, ["--version"], { timeoutMs: 15000 });
    const line = (stdout || stderr).trim().split(/\r?\n/)[0];
    return line && line.length > 0 ? line : undefined;
  } catch {
    return undefined;
  }
}

export interface RewindRunOptions {
  outputDir: string;
  metadataPath?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface RewindRunResult {
  outputDir: string;
  stdout: string;
  stderr: string;
}

/**
 * Run `rewind decompile <input> -o <outputDir>`. Throws a typed RewindError on
 * non-zero exit (kinds: metadata-missing · not-il2cpp · non-standard · usage · error).
 */
export async function decompileWithRewind(
  executable: string,
  inputPath: string,
  options: RewindRunOptions
): Promise<RewindRunResult> {
  const args = ["decompile", inputPath, "-o", options.outputDir];
  if (options.metadataPath) args.push("--metadata", options.metadataPath);
  const env = { ...process.env, ...(options.env ?? {}), REWIND_UTF8_OUTPUT: "1" };
  let result: { stdout: string; stderr: string };
  try {
    result = await runTool(executable, args, { env, timeoutMs: options.timeoutMs });
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { code?: number | string; signal?: string; killed?: boolean; stdout?: string; stderr?: string };
    if (typeof err.code === "string" && err.code !== "0") {
      // string errno (ENOENT, EACCES, ...) means the executable never ran
      throw new RewindError(
        `The rewind executable could not be launched (${err.code}); check REWIND_COMMAND / REWIND_HOME.`,
        "not-installed"
      );
    }
    if (err.killed || (typeof err.code === "string" && err.code.startsWith("SIG")) || (typeof err.code !== "number" && err.signal)) {
      throw new RewindError(
        `Rewind was killed by a signal (${err.signal ?? "SIGTERM"}) — with a timeoutMs/timeoutSeconds selected, this is a timeout; raise it.${detailOf(err)}`,
        "timeout"
      );
    }
    const exit = Number(err.code);
    if (!Number.isFinite(exit)) {
      throw new RewindError(`Rewind failed without an exit code.${detailOf(err)}`, "error");
    }
    throw classifyRewindFailure(exit, err.stderr ?? "", err.stdout ?? "");
  }
  return { outputDir: options.outputDir, stdout: result.stdout, stderr: result.stderr };
}

function detailOf(err: { stdout?: string; stderr?: string }): string {
  const detail = (err.stderr?.trim() || err.stdout?.trim() || "").split(/\r?\n/).find((l) => l.length > 0);
  return detail ? ` Server said: ${detail}` : "";
}

export type RewindFailureKind = "metadata-missing" | "not-il2cpp" | "non-standard" | "usage" | "timeout" | "error" | "not-installed";

export class RewindError extends Error {
  readonly kind: RewindFailureKind;

  constructor(message: string, kind: RewindFailureKind) {
    super(message);
    this.name = "RewindError";
    this.kind = kind;
  }
}

function classifyRewindFailure(exitCode: number, stderr: string, stdout: string): RewindError {
  const detail = (stderr.trim() || stdout.trim()).split(/\r?\n/).find((l) => l.length > 0) ?? "";
  if (exitCode === 3) {
    return new RewindError(
      `Rewind rejected the input as a non-standard IL2CPP build (protected or encrypted metadata; exit 3).${detail ? ` Server said: ${detail}` : ""}`,
      "non-standard"
    );
  }
  if (exitCode === 1) {
    if (/global-metadata/i.test(stderr + stdout)) {
      return new RewindError(
        `Rewind could not locate global-metadata.dat (exit 1). Point REWIND_METADATA at it or keep it beside the binary.${detail ? ` Server said: ${detail}` : ""}`,
        "metadata-missing"
      );
    }
    if (/no il2cpp binary|contains no il2cpp/i.test(stderr + stdout)) {
      return new RewindError(
        `Input is not an IL2CPP build (exit 1): Rewind found no GameAssembly.dll/libil2cpp.so. Mono builds decompile with --backend ilspy.${detail ? ` Server said: ${detail}` : ""}`,
        "not-il2cpp"
      );
    }
    return new RewindError(`Rewind failed (exit 1).${detail ? ` Server said: ${detail}` : ""}`, "error");
  }
  if (exitCode === 2) {
    return new RewindError(`Rewind usage error (exit 2).${detail ? ` Server said: ${detail}` : ""}`, "usage");
  }
  return new RewindError(`Rewind failed with exit code ${exitCode}.${detail ? ` Server said: ${detail}` : ""}`, "error");
}

export interface RewindRecoveryRow {
  category: string;
  member: string;
  reason: string;
}

/**
 * Parse recovery-report.tsv (rows: `<category>\t<member>\t<reason…>`; only
 * methods that are NOT fully recovered are listed). Tolerates ragged rows.
 */
export async function parseRecoveryReport(tsvPath: string): Promise<RewindRecoveryRow[]> {
  let text: string;
  try {
    text = await fs.readFile(tsvPath, "utf8");
  } catch {
    return [];
  }
  const rows: RewindRecoveryRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 2) continue;
    rows.push({ category: cols[0].trim(), member: cols[1].trim(), reason: cols.slice(2).join(" ").trim() });
  }
  return rows;
}

/** List recovered C# source files under `<outputDir>/src` (recursive, capped) —
 * namespaces may nest the output the same way ilspycmd project mode does. */
export async function listRewindSources(outputDir: string, maxFiles = 8): Promise<string[]> {
  const srcDir = path.join(outputDir, "src");
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    if (out.length >= maxFiles) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith(".cs")) out.push(full);
    }
  }
  await walk(srcDir);
  return out;
}
