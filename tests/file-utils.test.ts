import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { listFilesRecursively, resolveSafeOutputPath } from "../src/utils/file-utils.js";

// More files than a single spread call can pass on the call stack (~125k on Node 22+):
// one huge sub-directory used to fail the whole listing with RangeError.
const HUGE = 200_000;
const fakeRoot = path.resolve("fake-huge-tree/root");
const fakeSub = path.join(fakeRoot, "sub");

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const file = (name: string) => ({ name, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false });
  return {
    ...actual,
    readdir: async (dir: fs.PathLike, opts?: unknown) => {
      if (dir === fakeRoot) return [file("a.txt"), { name: "sub", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false }] as never;
      if (dir === fakeSub) return Array.from({ length: HUGE }, (_, i) => file(`f${i}.txt`)) as never;
      return actual.readdir(dir, opts as never);
    }
  };
});

describe("listFilesRecursively", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "file-utils-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function touch(rel: string): Promise<string> {
    const p = path.join(tmpDir, rel);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, "x");
    return p;
  }

  it("lists nested files and honours the depth limit", async () => {
    const files = [await touch("a.txt"), await touch("d1/b.txt"), await touch("d1/d2/c.txt"), await touch("d1/d2/d3/e.txt")];
    expect((await listFilesRecursively(tmpDir, 3)).sort()).toEqual(files.sort());
    expect((await listFilesRecursively(tmpDir, 2)).sort()).toEqual(files.slice(0, 3).sort());
    expect((await listFilesRecursively(tmpDir, 0)).sort()).toEqual([files[0]]);
  });

  it("does not follow symbolic links", async (ctx) => {
    const inside = await touch("real.txt");
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "file-utils-outside-"));
    await fs.writeFile(path.join(outside, "secret.txt"), "s");
    try {
      await fs.symlink(outside, path.join(tmpDir, "link-dir"), "junction");
      await fs.symlink(path.join(outside, "secret.txt"), path.join(tmpDir, "link-file"), "file");
    } catch {
      await fs.rm(outside, { recursive: true, force: true });
      ctx.skip();
    }
    try {
      expect((await listFilesRecursively(tmpDir, 5)).sort()).toEqual([inside]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("lists a sub-directory holding more files than a call-stack spread can pass", async () => {
    const files = await listFilesRecursively(fakeRoot, 4);
    expect(files).toHaveLength(HUGE + 1);
    expect(files[0]).toBe(path.join(fakeRoot, "a.txt"));
    expect(files[HUGE]).toBe(path.join(fakeSub, `f${HUGE - 1}.txt`));
  });
});

describe("resolveSafeOutputPath", () => {
  const root = path.resolve("safe-output-root");

  it("accepts names that merely start with dots: '..foo.txt' is not a traversal", async () => {
    // path.relative('C:/out', 'C:/out/..foo.txt') === '..foo.txt' — a leading '..' substring
    // used to trip the traversal test and reject legitimate names.
    expect(resolveSafeOutputPath(root, "..foo.txt")).toBe(path.resolve(root, "..foo.txt"));
    expect(resolveSafeOutputPath(root, "...x/y.bin")).toBe(path.resolve(root, "...x/y.bin"));
  });

  it.each(["../escape.txt", "..", "a/../../escape.txt"])("still rejects real traversal: %s", (entry) => {
    expect(resolveSafeOutputPath(root, entry)).toBeNull();
  });

  it("neutralizes a drive-letter path into a relative name instead of rejecting it", () => {
    expect(resolveSafeOutputPath(root, "C:/evil.txt")).toBe(path.resolve(root, "evil.txt"));
  });
});
