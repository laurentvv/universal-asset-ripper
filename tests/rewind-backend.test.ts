import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { RewindBackend } from "../src/decompiler/backends/rewind-backend.js";
import { parseRecoveryReport, findRewind } from "../src/utils/rewind.js";
import { DecompilerRegistry } from "../src/decompiler/decompiler-registry.js";

const rewindScript = fileURLToPath(new URL("./helpers/fake-rewind.mjs", import.meta.url));
const rewindFile = fileURLToPath(new URL("./helpers/fake-rewind.mjs", import.meta.url));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  type ExecFileCb = Parameters<typeof actual.execFile>[3];
  type ExecFileOpts = Parameters<typeof actual.execFile>[2];
  const redirect = (file: string, args: string[], opts: ExecFileOpts, cb: ExecFileCb) => {
    if (/rewind(\.exe)?$/i.test(file) || /fake-rewind\.mjs$/i.test(file)) {
      return actual.execFile(process.execPath, [rewindScript, ...args], opts, cb);
    }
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
  return { ...actual, execFile: redirect };
});

describe("rewind util", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rewind-test-"));
    delete process.env.REWIND_COMMAND;
    delete process.env.REWIND_HOME;
    delete process.env.REWIND_METADATA;
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
    delete process.env.REWIND_COMMAND;
    delete process.env.REWIND_HOME;
    delete process.env.REWIND_METADATA;
  });

  it("discovery: REWIND_COMMAND file, folder and REWIND_HOME portable layout; null when absent", async () => {
    await fs.writeFile(path.join(tmp, "game.bin"), "x");
    expect(await findRewind({})).toBeNull();

    const exe = path.join(tmp, "rewind.exe");
    await fs.writeFile(exe, "");
    expect(await findRewind({ REWIND_COMMAND: exe })).toBe(exe);
    expect(await findRewind({ REWIND_COMMAND: tmp })).toBe(exe);

    const portable = path.join(tmp, "home", "current");
    await fs.mkdir(portable, { recursive: true });
    await fs.writeFile(path.join(portable, "rewind.exe"), "");
    expect(await findRewind({ REWIND_HOME: path.join(tmp, "home") })).toBe(path.join(portable, "rewind.exe"));
  });

  it("recovery-report parsing: rows kept, ragged/empty lines tolerated, missing file = []", async () => {
    const tsv = path.join(tmp, "recovery-report.tsv");
    await fs.writeFile(tsv, "gaps\tA::B\tstack struct copy\n\nfailed\tC::D\tboom\tragged-reason\n");
    const rows = await parseRecoveryReport(tsv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ category: "gaps", member: "A::B", reason: "stack struct copy" });
    expect(rows[1].reason).toBe("ragged-reason");
    expect(await parseRecoveryReport(path.join(tmp, "absent.tsv"))).toEqual([]);
  });
});

describe("RewindBackend", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rewind-backend-"));
    delete process.env.REWIND_COMMAND;
    delete process.env.REWIND_HOME;
    delete process.env.REWIND_METADATA;
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
    delete process.env.REWIND_COMMAND;
    delete process.env.REWIND_HOME;
    delete process.env.REWIND_METADATA;
  });

  it("getInfo: found with version via REWIND_COMMAND; not found without config (offline)", async () => {
    const missing = await RewindBackend.getInfo({});
    expect(missing.found).toBe(false);
    expect(missing.id).toBe("rewind");
    expect(missing.hint).toContain("REWIND_COMMAND");

    process.env.REWIND_COMMAND = rewindFile;
    const info = await RewindBackend.getInfo();
    expect(info.found).toBe(true);
    expect(info.version).toBe("Rewind 0.1.274");
  });

  it("decompile happy path: REWIND_UTF8_OUTPUT set, sources returned, type match, recovery summary", async () => {
    const input = path.join(tmp, "game-partial.dll");
    await fs.writeFile(input, "MZ");
    const result = await RewindBackend.decompile(input, { executable: rewindFile, functionOrAddress: "GameManager" });
    expect(result.backendUsed).toBe("rewind");
    expect(result.code).toContain("public class GameManager");
    expect(result.functionTarget).toBe("GameManager");
    expect(result.warnings?.some((w) => w.includes("4 member(s) not fully recovered") && w.includes("gaps=2"))).toBe(true);
    expect(result.warnings?.some((w) => w.includes("recovery-report.tsv"))).toBe(true);
    const outDir = path.join(path.dirname(input), `.${path.basename(input)}-rewind`);
    await fs.access(outDir); // output landed where later audits can find it
  });

  it("exit 1 vs 3 map to distinct typed failures", async () => {
    const nometa = path.join(tmp, "nometa.bin");
    await fs.writeFile(nometa, "MZ");
    let error: unknown;
    try {
      await RewindBackend.decompile(nometa, { executable: rewindFile });
    } catch (e) {
      error = e;
    }
    expect((error as Error).name).toBe("RewindError");
    expect((error as Error & { kind: string }).kind).toBe("metadata-missing");
    expect((error as Error).message).toContain("REWIND_METADATA");

    const prot = path.join(tmp, "protected.bin");
    await fs.writeFile(prot, "MZ");
    error = undefined;
    try {
      await RewindBackend.decompile(prot, { executable: rewindFile });
    } catch (e) {
      error = e;
    }
    expect((error as Error & { kind: string }).kind).toBe("non-standard");
    expect((error as Error).message).toContain("protected");

    const notil = path.join(tmp, "notil2cpp.bin");
    await fs.writeFile(notil, "MZ");
    error = undefined;
    try {
      await RewindBackend.decompile(notil, { executable: rewindFile });
    } catch (e) {
      error = e;
    }
    expect((error as Error & { kind: string }).kind).toBe("not-il2cpp");
    expect((error as Error).message).toContain("--backend ilspy");
  });

  it("REWIND_METADATA env is passed as --metadata", async () => {
    process.env.REWIND_METADATA = "Z:/meta/global-metadata.dat";
    // with --metadata the fake no longer takes the metadata-missing path even
    // for a "nometa" input name, so success here proves the flag was passed.
    const nometa = path.join(tmp, "nometa.bin");
    await fs.writeFile(nometa, "MZ");
    const result = await RewindBackend.decompile(nometa, { executable: rewindFile });
    expect(result.backendUsed).toBe("rewind");
  });

  it("registry: rewind discoverable, never auto-selected, explicit-not-found fails loudly", async () => {
    delete process.env.GHIDRA_MCP_URL;
    delete process.env.GHIDRA_MCP_TOKEN;
    const backends = await DecompilerRegistry.getAvailableBackends();
    expect(backends.map((b) => b.id)).toContain("rewind");
    let resolved: string | null = null;
    try {
      resolved = await DecompilerRegistry.resolveBackend("auto", true);
    } catch {
      // machines with no native decompiler: auto throws; nothing to assert
    }
    if (resolved !== null) expect(resolved).not.toBe("rewind");
    await expect(DecompilerRegistry.resolveBackend("rewind", true)).rejects.toThrow(
      /rewind.*not installed or configured[\s\S]*REWIND_COMMAND/
    );
  });
});
