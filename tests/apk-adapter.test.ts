import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

// Any execFile of a fake "apktool.exe" is redirected to the fake node script, which
// behaves like `apktool d` over store-only fixtures. Other spawns are untouched. The
// custom promisify symbol is re-attached: `promisify(redirect)` in src/utils/exec.ts
// loses node's built-in one and would otherwise resolve with empty stdout/stderr.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const script = fileURLToPath(new URL("./helpers/fake-apktool.mjs", import.meta.url));
  type ExecFileCb = Parameters<typeof actual.execFile>[3];
  type ExecFileOpts = Parameters<typeof actual.execFile>[2];
  const redirect = (file: string, args: string[], opts: ExecFileOpts, cb: ExecFileCb) =>
    /apktool(\.exe)?$/i.test(file)
      ? actual.execFile(process.execPath, [script, ...args], opts, cb)
      : actual.execFile(file, args, opts, cb);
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

import { EngineDetector } from "../src/core/detector/engine-detector.js";
import { ApkAdapter } from "../src/adapters/apk-adapter.js";
import { ApplicationAuditor } from "../src/pipeline/application-auditor.js";
import { findApktool } from "../src/utils/apktool.js";
import { writeApkFixture } from "./helpers/apk-writer.js";
import { buildAxmlManifest, TYPE_INT_DEC } from "./helpers/axml-builder.js";
import { buildArsc, TYPE_STRING } from "./helpers/arsc-builder.js";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

// Binary AXML manifest with the same summary the fake apktool emits as text:
// both inspect (dependency-free parse) and extract (decode) report the same details.
// The application label is a resource reference (the common aapt2 layout) resolved
// through resources.arsc at inspect time.
const MANIFEST_AXML = buildAxmlManifest({
  package: "com.example.syntheticgame",
  versionCode: { value: 7, type: TYPE_INT_DEC },
  versionName: "1.4.2",
  minSdk: "24",
  targetSdk: "34",
  permissions: ["android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE"],
  appLabelRef: 0x7f010000 // string type id 1, entry 0 = app_name
});

const ARSC_BYTES = buildArsc([
  { type: "string", name: "app_name", valueType: TYPE_STRING, value: "Synthetic Game" },
  { type: "string", name: "menu_ok", valueType: TYPE_STRING, value: "OK" },
  { type: "drawable", name: "icon", valueType: TYPE_STRING, value: "res/drawable-hdpi/icon.png" },
  { type: "layout", name: "main", valueType: TYPE_STRING, value: "res/layout/main.xml" }
]);

async function writeFixture(apkPath: string): Promise<string> {
  return writeApkFixture(apkPath, [
    { name: "AndroidManifest.xml", data: MANIFEST_AXML },
    { name: "resources.arsc", data: ARSC_BYTES },
    { name: "classes.dex", data: Buffer.from("dex\n", "utf8") },
    { name: "assets/data/levels.json", data: Buffer.from('{"levels":[1,2,3]}', "utf8") },
    { name: "assets/textures/logo.png", data: PNG_BYTES },
    { name: "res/layout/main.xml", data: Buffer.from("<LinearLayout/>", "utf8") },
    { name: "lib/arm64-v8a/libgame.so", data: Buffer.from("\x7fELF", "ascii") }
  ]);
}

describe("APK detection, apktool bridge and audit", () => {
  let tmpDir: string;
  let logFile: string;
  const saved = { ...process.env };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "uar-apk-"));
    logFile = path.join(tmpDir, "apktool-log.jsonl");
    process.env.FAKE_APKTOOL_LOG = logFile;
    delete process.env.FAKE_APKTOOL_MODE;
    delete process.env.APKTOOL_PATH;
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

  async function readLog(): Promise<Array<{ event: string; args?: string[]; outDir?: string; smali?: boolean }>> {
    const text = await fs.readFile(logFile, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }

  describe("EngineDetector", () => {
    it("detects an .apk as engine android with an honest decode note", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const result = await EngineDetector.detect(apk);
      expect(result.engine).toBe("android");
      expect(result.containerType).toBe("APK");
      expect(result.confidence).toBeGreaterThanOrEqual(0.9);
      expect(result.details.notes.join(" ")).toContain("apktool");
    });

    it("recognizes .xapk as a split bundle and says the base .apk is the decode target", async () => {
      const xapk = await writeApkFixture(path.join(tmpDir, "bundle.xapk"), [
        { name: "manifest.json", data: Buffer.from("{}", "utf8") }
      ]);
      const result = await EngineDetector.detect(xapk);
      expect(result.engine).toBe("android");
      expect(result.containerType).toBe("XAPK (split bundle)");
      expect(result.details.notes.join(" ")).toContain("base .apk");
    });

    it("does not claim android for a non-zip file with an .apk extension", async () => {
      const fake = path.join(tmpDir, "notapk.apk");
      await fs.writeFile(fake, "definitely not a zip");
      const result = await EngineDetector.detect(fake);
      expect(result.engine).not.toBe("android");
    });
  });

  describe("findApktool", () => {
    it("honours APKTOOL_PATH as a file or as a folder, then PATH", async () => {
      const exeName = process.platform === "win32" ? "apktool.exe" : "apktool";
      const dir = path.join(tmpDir, "tools");
      await fs.mkdir(dir);
      const exe = path.join(dir, exeName);
      await fs.writeFile(exe, "x");

      expect(await findApktool({ APKTOOL_PATH: exe, PATH: "" })).toBe(exe);
      expect(await findApktool({ APKTOOL_PATH: dir, PATH: "" })).toBe(exe);
      expect(await findApktool({ PATH: [path.join(tmpDir, "nope"), dir].join(path.delimiter) })).toBe(exe);
      expect(await findApktool({ APKTOOL_PATH: path.join(tmpDir, "missing"), PATH: "" })).toBeNull();
      expect(await findApktool({ PATH: "" })).toBeNull();
    });
  });

  describe("ApkAdapter.inspect", () => {
    it("lists the container dependency-free and reports the manifest summary from the binary AXML", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      // No APKTOOL_PATH set (beforeEach deletes it) and no exe on PATH: inspect works anyway

      const manifest = await new ApkAdapter().inspect(apk);
      expect(manifest.engine).toBe("android");
      expect(manifest.details).toMatchObject({
        package: "com.example.syntheticgame",
        versionName: "1.4.2",
        versionCode: "7",
        minSdk: "24",
        targetSdk: "34"
      });
      expect((manifest.details!.permissions as string[]).length).toBe(2);
      expect(manifest.engineVersion).toBe("1.4.2");
      // Application label: a resource reference resolved through the native ARSC parse
      expect(manifest.details!.applicationLabel).toBe("Synthetic Game");
      // Resource table summary (dependency-free ARSC parse)
      const resources = manifest.details!.resources as {
        resourceCount: number;
        stringCount: number;
        typeNames: string[];
        stringSamples: Array<{ name: string; value: string }>;
      };
      expect(resources.resourceCount).toBe(4);
      expect(resources.stringCount).toBe(2);
      expect(resources.typeNames).toEqual(["drawable", "layout", "string"]);
      expect(resources.stringSamples).toContainEqual({ name: "app_name", value: "Synthetic Game" });
      // res/ file entries carry their logical resource name
      const layoutAsset = manifest.assets.find((a) => a.path === "res/layout/main.xml");
      expect(layoutAsset?.metadata?.resource).toBe("layout/main");
      // assets + res categorized straight from the zip entries, textures by extension
      expect(manifest.byCategory.texture.count).toBeGreaterThanOrEqual(1);
      expect(manifest.byCategory.config.count).toBeGreaterThanOrEqual(2);
      expect((manifest.details!.notes as string[]).join(" ")).toContain("without external tools");
      // No decode happened: the fake apktool was never spawned
      expect(await readLog()).toEqual([]);
    });

    it("keeps smali sources when extract is run with smali enabled", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const exeName = process.platform === "win32" ? "apktool.exe" : "apktool";
      const exe = path.join(tmpDir, exeName);
      await fs.writeFile(exe, "x");
      process.env.APKTOOL_PATH = exe;

      const out = path.join(tmpDir, "out");
      const result = await new ApkAdapter().extract(apk, { outputDir: out, smali: true });
      expect(result.success).toBe(true);
      expect(result.extractedCount).toBeGreaterThan(0);
      const log = await readLog();
      expect(log.some((l) => l.event === "decoded" && l.smali === true)).toBe(true);
      const smaliFile = path.join(out, "apktool-decoded", "smali", "com", "example", "MainActivity.smali");
      expect(await fs.stat(smaliFile)).toBeTruthy();
    });

    it("fails honestly when apktool is not installed", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const result = await new ApkAdapter().extract(apk, { outputDir: path.join(tmpDir, "out") });
      expect(result.success).toBe(false);
      expect(result.errors[0].error).toContain("apktool is not installed");
    });

    it("rejects categories/filter like the Unity adapter instead of silently ignoring them", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const result = await new ApkAdapter().extract(apk, {
        outputDir: path.join(tmpDir, "out"),
        categories: ["texture"]
      });
      expect(result.success).toBe(false);
      expect(result.errors[0].error).toContain("categories/filter are not supported");
    });

    it("honours dryRun: the output dir stays untouched (the preview is the dependency-free listing)", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));

      const out = path.join(tmpDir, "out");
      const result = await new ApkAdapter().extract(apk, { outputDir: out, dryRun: true });
      expect(result.success).toBe(true);
      expect(result.extractedCount).toBeGreaterThan(0);
      // Nothing written where the real extraction would write
      await expect(fs.access(out)).rejects.toThrow();
      await expect(fs.access(path.join(out, "apktool-decoded"))).rejects.toThrow();
    });
  });

  describe("ApplicationAuditor.auditApk", () => {
    it("decodes the package and writes a report with manifest summary and asset inventory", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const exeName = process.platform === "win32" ? "apktool.exe" : "apktool";
      const exe = path.join(tmpDir, exeName);
      await fs.writeFile(exe, "x");
      process.env.APKTOOL_PATH = exe;
      const out = path.join(tmpDir, "audit-out");

      const report = await ApplicationAuditor.auditApk(apk, { outputDir: out });
      expect(report.engine).toBe("android");
      expect(report.android).toBeDefined();
      expect(report.android!.apktoolAvailable).toBe(true);
      expect(report.android!.manifest!.package).toBe("com.example.syntheticgame");
      expect(report.android!.assetsByCategory!["texture"]!.count).toBeGreaterThanOrEqual(1);
      expect(report.android!.decodedRoot).toBe(path.join(out, "apktool-decoded"));
      expect(report.recommendations.join(" ")).toContain("permissions");
      expect(report.recommendations.join(" ")).toContain("jadx");

      const savedReport = JSON.parse(await fs.readFile(path.join(out, "audit-report.json"), "utf8"));
      expect(savedReport.android.manifest.package).toBe("com.example.syntheticgame");
      const markdown = await fs.readFile(path.join(out, "audit-report.md"), "utf8");
      expect(markdown).toContain("## Android Package");
      expect(markdown).toContain("com.example.syntheticgame");
    });

    it("degrades without apktool: manifest still parsed from the binary AXML, decode recommendation kept", async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const report = await ApplicationAuditor.auditApk(apk);
      expect(report.android!.apktoolAvailable).toBe(false);
      expect(report.android!.decodedRoot).toBeUndefined();
      // Manifest summary survives via the dependency-free AXML fallback
      expect(report.android!.manifest!.package).toBe("com.example.syntheticgame");
      expect(report.android!.manifest!.permissions.length).toBe(2);
      expect(report.android!.notes.join(" ")).toContain("apktool not found");
      expect(report.android!.notes.join(" ")).toContain("without external tools");
      expect(report.recommendations.join(" ")).toContain("scoop install apktool");
    });

    it("auditTarget routes APK files to the Android audit and directories to the PE pipeline", { timeout: 30_000 }, async () => {
      const apk = await writeFixture(path.join(tmpDir, "game.apk"));
      const exeName = process.platform === "win32" ? "apktool.exe" : "apktool";
      const exe = path.join(tmpDir, exeName);
      await fs.writeFile(exe, "x");
      process.env.APKTOOL_PATH = exe;

      const apkReport = await ApplicationAuditor.auditTarget(apk);
      expect(apkReport.engine).toBe("android");

      // decompile:false: this test checks routing, not Phase 4b (a real Ghidra decompile run
      // would take ~20s per binary when Ghidra is installed on the machine)
      const dirReport = await ApplicationAuditor.auditTarget(tmpDir, { decompile: false });
      expect(dirReport.android).toBeUndefined();
    });
  });
});
