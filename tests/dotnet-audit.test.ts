import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

// execFile of fake "ilspycmd.exe" / "baml2xaml.exe" is redirected to the fake node
// scripts. Other spawns are untouched. The custom promisify symbol is re-attached:
// `promisify(redirect)` in src/utils/exec.ts loses node's built-in one and would
// otherwise resolve with empty stdout/stderr.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const ilspyScript = fileURLToPath(new URL("./helpers/fake-ilspycmd.mjs", import.meta.url));
  const bamlScript = fileURLToPath(new URL("./helpers/fake-baml2xaml.mjs", import.meta.url));
  type ExecFileCb = Parameters<typeof actual.execFile>[3];
  type ExecFileOpts = Parameters<typeof actual.execFile>[2];
  const redirect = (file: string, args: string[], opts: ExecFileOpts, cb: ExecFileCb) => {
    if (/ilspycmd(\.exe)?$/i.test(file)) return actual.execFile(process.execPath, [ilspyScript, ...args], opts, cb);
    if (/baml2xaml(\.exe)?$/i.test(file)) return actual.execFile(process.execPath, [bamlScript, ...args], opts, cb);
    return actual.execFile(file, args, opts, cb);
  };
  (redirect as unknown as Record<symbol, unknown>)[util.promisify.custom] = (
    file: string,
    args: string[],
    opts: ExecFileOpts
  ): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      redirect(file, args, opts, (err, stdout, stderr) => {
        if (err) {
          const enriched = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
          enriched.stdout = String(stdout ?? "");
          enriched.stderr = String(stderr ?? "");
          reject(enriched);
        } else {
          resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
        }
      });
    });
  return {
    ...actual,
    execFile: redirect as typeof actual.execFile
  };
});

import { ApplicationAuditor } from "../src/pipeline/application-auditor.js";
import { ILSpyBackend } from "../src/decompiler/backends/ilspy-backend.js";
import { DecompilerRegistry } from "../src/decompiler/decompiler-registry.js";
import { minimalDotNetPe, minimalPe } from "./helpers/minimal-pe.js";

describe(".NET audit pipeline (ilspycmd + BAML→XAML)", () => {
  let tmpDir: string;
  let ilspyLog: string;
  let bamlLog: string;
  const saved = { ...process.env };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "uar-dotnet-"));
    ilspyLog = path.join(tmpDir, "ilspy-log.jsonl");
    bamlLog = path.join(tmpDir, "baml-log.jsonl");
    process.env.FAKE_ILSPY_LOG = ilspyLog;
    process.env.FAKE_BAML_LOG = bamlLog;
    delete process.env.FAKE_ILSPY_MODE;
    delete process.env.FAKE_BAML_MODE;
    delete process.env.ILSPYCMD_PATH;
    delete process.env.BAMLTOOL_PATH;
  });

  afterEach(async () => {
    // Restore keys in place: replacing the whole process.env object breaks env propagation to
    // child processes on Node >= 26 (children keep seeing the stale native environment block).
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function stubTools(): Promise<void> {
    process.env.ILSPYCMD_PATH = path.join(tmpDir, "ilspycmd.exe");
    process.env.BAMLTOOL_PATH = path.join(tmpDir, "baml2xaml.exe");
    await fs.writeFile(process.env.ILSPYCMD_PATH, "x");
    await fs.writeFile(process.env.BAMLTOOL_PATH, "x");
  }

  async function writeAppDir(): Promise<string> {
    const appDir = path.join(tmpDir, "WpfApp");
    await fs.mkdir(appDir);
    // "app.exe" sorts first among root exes => deterministic primary (managed)
    await fs.writeFile(path.join(appDir, "app.exe"), minimalDotNetPe());
    await fs.writeFile(path.join(appDir, "zz-native.exe"), minimalPe());
    return appDir;
  }

  describe("ILSpyBackend", () => {
    it("reports readiness from ILSPYCMD_PATH and a --version probe", async () => {
      await stubTools();
      const info = await ILSpyBackend.getInfo();
      expect(info.id).toBe("ilspy");
      expect(info.found).toBe(true);
      expect(info.version).toBe("11.3.0.10298");
      expect(info.capabilities.decompilation).toBe(true);
      expect(info.capabilities.disassembly).toBe(false);
    });

    it("decompiles through ilspycmd project mode and returns the C# source", async () => {
      await stubTools();
      const assembly = path.join(tmpDir, "WpfApp.exe");
      await fs.writeFile(assembly, minimalDotNetPe());

      const result = await ILSpyBackend.decompile(assembly);
      expect(result.backendUsed).toBe("ilspy");
      expect(result.code).toContain("public partial class App");
      expect(result.warnings?.[0]).toContain("2 .cs files");
    });
  });

  describe("DecompilerRegistry", () => {
    it("lists ilspy among the backends and honours an explicit ilspy request", async () => {
      await stubTools();
      const backends = await DecompilerRegistry.getAvailableBackends();
      expect(backends.map((b) => b.id)).toContain("ilspy");
      // ilspy is never auto-selected for native decompilation (auto either picks a
      // native engine or throws the install-guidance error on a machine without one)
      const auto = await DecompilerRegistry.resolveBackend(undefined, true).catch((e: Error) => e);
      if (!(auto instanceof Error)) expect(auto).not.toBe("ilspy");
      const explicit = await DecompilerRegistry.resolveBackend("ilspy", true);
      expect(explicit).toBe("ilspy");
    });
  });

  describe("ApplicationAuditor .NET branch", () => {
    it("audits a .NET exe with ilspycmd decompilation, BAML→XAML and honest skips", async () => {
      await stubTools();
      const appDir = await writeAppDir();
      const out = path.join(tmpDir, "audit-out");

      const report = await ApplicationAuditor.auditDirectory(appDir, { decompile: true, outputDir: out });

      const managedExe = report.executables.find((e) => e.name === "app.exe")!;
      expect(managedExe.managed).toBeDefined();
      expect(managedExe.managed!.framework).toBe(".NET");
      expect(managedExe.managed!.decompiled).toBe(true);
      expect(managedExe.managed!.decompiledFileCount).toBe(2);
      expect(managedExe.managed!.bamlCount).toBe(1);
      expect(managedExe.managed!.xamlCount).toBe(1);
      // managed: entry-point disassembly skipped (CIL, not machine code)
      expect(managedExe.entryPointDisassembly).toHaveLength(0);
      // native sibling: no managed info, normal disassembly attempt
      const nativeExe = report.executables.find((e) => e.name === "zz-native.exe")!;
      expect(nativeExe.managed).toBeUndefined();

      // managed primary never goes through the native WinMain decompilation
      const primary = report.primaryExecutable!;
      expect(primary.name).toBe("app.exe");
      expect(primary.managed).toBeDefined();
      expect(primary.decompiledFunctions).toBeUndefined();

      // artifacts on disk
      const csFiles = await fs.readdir(path.join(out, "decompiled-dotnet", "app"), { recursive: true });
      expect(csFiles.filter((f) => String(f).endsWith(".cs")).length).toBe(2);
      const xaml = await fs.readFile(path.join(out, "baml-xaml", "app", "xaml", "mainwindow.xaml"), "utf8");
      expect(xaml).toContain("<Window");

      const markdown = await fs.readFile(path.join(out, "audit-report.md"), "utf8");
      expect(markdown).toContain("## .NET Managed Assemblies");
      expect(markdown).toContain("1/1 BAML entries");
    });

    it("degrades honestly when ilspycmd and the BAML tool are missing", async () => {
      const appDir = await writeAppDir();
      const out = path.join(tmpDir, "audit-out2");

      // Deterministic "no tools" state: empty PATH (no dotnet, no binutils — the
      // binutils-dependent steps degrade to empty inventories), no tools home, and
      // no configured overrides. afterEach restores the real environment.
      delete process.env.ILSPYCMD_PATH;
      delete process.env.BAMLTOOL_PATH;
      process.env.PATH = "";
      process.env.USERPROFILE = "Z:\\nonexistent-uar";
      process.env.HOME = "/nonexistent-uar";

      const report = await ApplicationAuditor.auditDirectory(appDir, { decompile: true, outputDir: out });
      const managedExe = report.executables.find((e) => e.name === "app.exe")!;
      expect(managedExe.managed!.decompiled).toBe(false);
      expect(managedExe.managed!.toolAvailable).toBe(false);
      expect(managedExe.managed!.notes.join(" ")).toContain("ilspycmd not found");
      expect(managedExe.managed!.notes.join(" ")).toContain("BAML→XAML tool unavailable");
      // the audit itself still completed with honest empty PE inventories
      expect(managedExe.cliFlags).toHaveLength(0);
      expect(managedExe.importedFunctionCount).toBe(0);
    });

    it("skips managed DLLs in the native export decompilation loop", async () => {
      await stubTools();
      const appDir = await writeAppDir();
      const dll = path.join(appDir, "plugin.dll");
      await fs.writeFile(dll, minimalDotNetPe());

      const report = await ApplicationAuditor.auditDirectory(appDir, { decompile: true, outputDir: path.join(tmpDir, "audit-out3") });
      const dllSummary = report.siblingDlls.find((d) => d.name === "plugin.dll")!;
      expect(dllSummary.managed).toBe(true);
      expect(dllSummary.decompiledFunctions).toBeUndefined();
    });
  });
});
