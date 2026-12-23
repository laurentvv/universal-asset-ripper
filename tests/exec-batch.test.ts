import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { runTool } from "../src/utils/exec.js";

// Windows .bat/.cmd wrappers (Ghidra analyzeHeadless.bat, npm shims) cannot be spawned
// directly on Node >= 18.20/20.12: runTool routes them through `cmd.exe /d /s /c` with
// verbatim quoting, so paths with spaces and ordinary arguments survive.
describe("runTool spawns Windows batch files", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "exec-bat-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("runs a .bat with a quoted path and args", async (ctx) => {
    if (process.platform !== "win32") ctx.skip();
    const dirWithSpace = path.join(tmpDir, "tool dir");
    await fs.mkdir(dirWithSpace);
    const bat = path.join(dirWithSpace, "echo-tool.bat");
    await fs.writeFile(bat, "@echo off\r\necho ARG1=%1 ARG2=%2\r\n", "utf8");

    const { stdout } = await runTool(bat, ["hello", "second arg"]);
    expect(stdout.trim()).toBe("ARG1=hello ARG2=\"second arg\"");
  });

  it("still fails honestly when the batch exits non-zero", async (ctx) => {
    if (process.platform !== "win32") ctx.skip();
    const bat = path.join(tmpDir, "failing.bat");
    await fs.writeFile(bat, "@echo off\r\nexit /b 3\r\n", "utf8");
    await expect(runTool(bat, [])).rejects.toMatchObject({ code: 3 });
  });
});
