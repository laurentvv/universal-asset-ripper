import { describe, it, expect } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { runDoctor, probeVersion } from "../src/utils/doctor.js";

const execAsync = promisify(exec);

describe("probeVersion", () => {
  it("returns the first line of the tool's version output", async () => {
    expect(await probeVersion(process.execPath, ["--version"], 10_000)).toBe(`v${process.versions.node}`);
  });

  it("gives up on a tool that never answers instead of hanging the doctor", async () => {
    const started = Date.now();
    const version = await probeVersion(process.execPath, ["-e", "setInterval(() => {}, 1000)"], 500);
    expect(version).toBeNull();
    expect(Date.now() - started).toBeLessThan(8000);
  });
});

describe("doctor", { timeout: 15000 }, () => {
  it("reports node and optional tools", async () => {
    const report = await runDoctor({ PATH: "" });
    const names = report.checks.map((c) => c.name);
    expect(names).toEqual([
      "node",
      "repak",
      "AssetRipper",
      "rea",
      "ghidra",
      "ghidra-rest",
      "cutter",
      "hopper",
      "ida",
      "binutils",
      "ilspy",
      "rewind",
      "ilspycmd",
      "apktool",
      "droidasc"
    ]);
    const node = report.checks[0];
    expect(node.found).toBe(true);
    expect(node.version).toBe(process.versions.node);
    expect(report.checks.find((c) => c.name === "AssetRipper")!.found).toBe(false);
    expect(report.ok).toBe(true);
  });

  it("reports ilspycmd and apktool as not found on an empty PATH", async () => {
    // USERPROFILE/HOME point away from the real profile so a locally installed
    // ~/.dotnet/tools/ilspycmd cannot flip the assertion machine-dependently.
    const report = await runDoctor({ PATH: "", USERPROFILE: "Z:\\nonexistent-uar", HOME: "/nonexistent-uar" });
    const ilspy = report.checks.find((c) => c.name === "ilspycmd")!;
    const apktool = report.checks.find((c) => c.name === "apktool")!;
    expect(ilspy.found).toBe(false);
    expect(ilspy.hint).toContain("dotnet tool install -g ilspycmd");
    expect(apktool.found).toBe(false);
    expect(apktool.hint).toContain("apktool.org");
    expect(ilspy.required).toBe(false);
    expect(apktool.required).toBe(false);
  });

  it("falls back to the .dotnet/tools install location for ilspycmd", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "uar-doctor-"));
    try {
      const toolsDir = path.join(home, ".dotnet", "tools");
      await fs.mkdir(toolsDir, { recursive: true });
      const exe = process.platform === "win32" ? "ilspycmd.exe" : "ilspycmd";
      await fs.writeFile(path.join(toolsDir, exe), "", "utf8");
      const report = await runDoctor({ PATH: "", USERPROFILE: home, HOME: home });
      const ilspy = report.checks.find((c) => c.name === "ilspycmd")!;
      expect(ilspy.found).toBe(true);
      expect(ilspy.path).toBe(path.join(toolsDir, exe));
      expect(ilspy.version).toBe("found");
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it("'ripper doctor --json' prints a JSON report", async () => {
    const cli = path.resolve("./dist/cli/index.js");
    const { stdout } = await execAsync(`node "${cli}" doctor --json`);
    const parsed = JSON.parse(stdout);
    expect(parsed.checks[0].name).toBe("node");
    expect(Array.isArray(parsed.checks)).toBe(true);
  });
});
