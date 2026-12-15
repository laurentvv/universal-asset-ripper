import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runTool } from "./exec.js";

/**
 * Headless .NET decompilation through ilspycmd (ILSpy command line, MIT,
 * https://github.com/icsharpcode/ILSpy) and the BAML→XAML companion tool
 * (tools/baml2xaml, ICSharpCode.BamlDecompiler recipe).
 */

const WINDOWS = process.platform === "win32";
export const ILSPYCMD_EXE = WINDOWS ? "ilspycmd.exe" : "ilspycmd";

export interface IlspyRunOptions {
  /** Executable override (tests); otherwise resolved via findIlspycmd() */
  executable?: string;
  /** Arguments placed before the subcommand (tests: a script path when executable is node) */
  prefixArgs?: string[];
  timeoutMs?: number;
}

/**
 * Locate ilspycmd: ILSPYCMD_PATH (a file, or a folder containing it) first, then every
 * PATH entry, then the .NET global-tools install location (<user>/.dotnet/tools).
 */
export async function findIlspycmd(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = env.ILSPYCMD_PATH?.trim();
  if (configured) {
    try {
      const stat = await fs.stat(configured);
      if (stat.isFile()) return configured;
      if (stat.isDirectory()) {
        const candidate = path.join(configured, ILSPYCMD_EXE);
        try {
          if ((await fs.stat(candidate)).isFile()) return candidate;
        } catch {
          // folder without the executable: fall through
        }
      }
    } catch {
      // Configured path is wrong: fall through to PATH
    }
  }

  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(path.delimiter).filter((d) => d.length > 0)) {
    const candidate = path.join(dir, ILSPYCMD_EXE);
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // continue
    }
  }

  const home = env.USERPROFILE || env.HOME;
  if (home) {
    const candidate = path.join(home, ".dotnet", "tools", ILSPYCMD_EXE);
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // not installed via dotnet tool
    }
  }
  return null;
}

/** ilspycmd --version (also serves as the availability probe) */
export async function ilspyVersion(executable: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await runTool(executable, ["--version"]);
    const line = (stdout || stderr).trim().split(/\r?\n/)[0];
    return line && line.length > 0 ? line : null;
  } catch {
    return null;
  }
}

/**
 * Decompile a .NET assembly to C# with `ilspycmd -p` (whole-assembly project mode).
 * Returns the produced .cs sources (flattened read; large assemblies can produce
 * many files, so callers cap what they keep).
 */
export async function decompileAssembly(
  assemblyPath: string,
  outputDir: string,
  options: IlspyRunOptions = {}
): Promise<{ outputDir: string; files: string[] }> {
  const executable = options.executable ?? (await findIlspycmd());
  if (!executable) {
    throw new Error(
      "ilspycmd is not installed or configured. Install it with 'dotnet tool install -g ilspycmd', or set ILSPYCMD_PATH."
    );
  }
  await fs.mkdir(outputDir, { recursive: true });
  const args = [...(options.prefixArgs ?? []), "-p", "-o", outputDir, assemblyPath];
  await runTool(executable, args, { timeoutMs: options.timeoutMs });
  const files = await listCsFiles(outputDir, 8);
  return { outputDir, files };
}

async function listCsFiles(dir: string, maxFiles: number): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    if (out.length >= maxFiles) return;
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      if (out.length >= maxFiles) return;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".cs")) out.push(full);
    }
  }
  await walk(dir);
  return out;
}

/**
 * Locate the BAML→XAML companion tool: BAMLTOOL_PATH (prebuilt executable) first,
 * then the repository's tools/baml2xaml project driven through `dotnet run`
 * (dotnet must be on PATH; the first run compiles, afterwards the build is cached).
 * The project is anchored on this module's own location (works from any cwd), with
 * the caller-supplied root as fallback for globally installed copies.
 */
export async function findBamlTool(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ executable: string; prefixArgs: string[] } | null> {
  const configured = env.BAMLTOOL_PATH?.trim();
  if (configured) {
    try {
      if ((await fs.stat(configured)).isFile()) return { executable: configured, prefixArgs: [] };
    } catch {
      // configured path wrong: fall through
    }
  }

  const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (const root of [moduleRoot, repoRoot]) {
    const projectDir = path.join(root, "tools", "baml2xaml");
    try {
      if (!(await fs.stat(path.join(projectDir, "baml2xaml.csproj"))).isFile()) continue;
      const pathVar = env.PATH ?? env.Path ?? "";
      for (const dir of pathVar.split(path.delimiter).filter((d) => d.length > 0)) {
        const dotnet = path.join(dir, WINDOWS ? "dotnet.exe" : "dotnet");
        try {
          if ((await fs.stat(dotnet)).isFile()) return { executable: dotnet, prefixArgs: ["run", "--project", projectDir, "--"] };
        } catch {
          // continue
        }
      }
    } catch {
      // tool project not present in this root
    }
  }
  return null;
}

export interface BamlToolResult {
  outputDir: string;
  bamlCount: number;
  xamlCount: number;
  errors: string[];
}

/**
 * Run the BAML→XAML tool on a .NET assembly: extracts `.g.resources` BAML entries and
 * decompiles each to XAML (ICSharpCode.BamlDecompiler). The tool reports its own
 * per-entry errors in _errors.log; counts reflect what it wrote.
 */
export async function decompileBaml(
  assemblyPath: string,
  outputDir: string,
  repoRoot: string,
  options: IlspyRunOptions = {}
): Promise<BamlToolResult> {
  const resolved = options.executable ? { executable: options.executable, prefixArgs: options.prefixArgs ?? [] } : await findBamlTool(repoRoot);
  if (!resolved) {
    throw new Error(
      "The BAML→XAML tool is not available. Build tools/baml2xaml (dotnet build) and set BAMLTOOL_PATH, or install the .NET SDK with dotnet on PATH."
    );
  }
  await fs.mkdir(outputDir, { recursive: true });
  const args = [...resolved.prefixArgs, outputDir, assemblyPath];
  await runTool(resolved.executable, args, { timeoutMs: options.timeoutMs });

  const xamlFiles = (await fs.readdir(path.join(outputDir, "xaml"), { recursive: true })).filter((f) => f.endsWith(".xaml"));
  const bamlFiles = (await fs.readdir(path.join(outputDir, "baml"), { recursive: true })).filter((f) => f.endsWith(".baml"));
  let errors: string[] = [];
  try {
    const log = await fs.readFile(path.join(outputDir, "_errors.log"), "utf8");
    errors = log.split(/\r?\n/).filter((l) => l.length > 0);
  } catch {
    // no errors logged
  }
  return { outputDir, bamlCount: bamlFiles.length, xamlCount: xamlFiles.length, errors };
}
