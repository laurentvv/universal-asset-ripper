import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fileURLToPath } from "node:url";
import {
  findDroidasc,
  parseDroidascRefs,
  droidascFindRefs,
  droidascGetClass,
  droidascGetManifest,
  droidascListClasses,
  droidascVersion
} from "../src/utils/droidasc.js";

const fakeScript = fileURLToPath(new URL("./helpers/fake-droidasc.mjs", import.meta.url));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  type ExecFileCb = Parameters<typeof actual.execFile>[3];
  type ExecFileOpts = Parameters<typeof actual.execFile>[2];
  const redirect = (file: string, args: string[], opts: ExecFileOpts, cb: ExecFileCb) => {
    if (/droidasc(\.exe|\.cmd)?$/i.test(file) || /fake-droidasc\.mjs$/i.test(file)) {
      return actual.execFile(process.execPath, [fakeScript, ...args], opts, cb);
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

describe("droidasc ref parsing", () => {
  it("parses pipe-delimited findrefs lines (dex | cls->method | matched=(...))", () => {
    const refs = parseDroidascRefs(
      "classes2.dex | Lorg/app/Repo;->update | matched=(index-v1.jar)\n" +
        "classes.dex | Lorg/app/Main;->start | matched=(/index-v1.jar; index-v1.jar)\n"
    );
    expect(refs).toHaveLength(2);
    expect(refs[0]).toEqual({ dex: "classes2.dex", target: "Lorg/app/Repo;->update", matched: "index-v1.jar" });
    expect(refs[1].matched).toBe("/index-v1.jar; index-v1.jar");
  });

  it("empty and unparsable output are tolerated (empty list, not error)", () => {
    expect(parseDroidascRefs("")).toEqual([]);
    expect(parseDroidascRefs("\n\n")).toEqual([]);
    expect(parseDroidascRefs("some progress noise\n")).toEqual([]);
  });
});

describe("droidasc commands (via fake tool, real runTool path)", () => {
  beforeEach(() => {
    delete process.env.DROIDASC_COMMAND;
  });

  afterEach(() => {
    delete process.env.DROIDASC_COMMAND;
  });

  it("findDroidasc resolves DROIDASC_COMMAND and returns null without config", async () => {
    expect(await findDroidasc({ PATH: "" })).toBeNull();
    expect(await findDroidasc({ DROIDASC_COMMAND: fakeScript, PATH: "" })).toBe(fakeScript);
  });

  it("version probe returns the fake's version string", async () => {
    expect(await droidascVersion(fakeScript)).toBe("0.1.2.post6");
  });

  it("findrefs parses structured refs and passes query/threads through", async () => {
    const refs = await droidascFindRefs(fakeScript, "app.apk", "string", "index-v1.jar", { threads: 4 });
    expect(refs).toHaveLength(3);
    expect(refs[0].dex).toBe("classes2.dex");
    // pins both the query and the --threads placement (must precede positionals)
    expect(refs[0].matched).toBe("index-v1.jar;threads=4");
    const empty = await droidascFindRefs(fakeScript, "app.apk", "type", "nothing");
    expect(empty).toEqual([]);
  });

  it("getmanifest and getclass passthrough return tool output", async () => {
    const manifest = await droidascGetManifest(fakeScript, "app.apk");
    expect(manifest).toContain('<manifest package="org.app"');
    const cls = await droidascGetClass(fakeScript, "app.apk", "org.app.Repo");
    expect(cls).toContain("public final class Repo");
    const classes = await droidascListClasses(fakeScript, "app.apk");
    expect(classes).toEqual(["Lorg/app/Main;", "Lorg/app/Repo;"]);
  });
});
