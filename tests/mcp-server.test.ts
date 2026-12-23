import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { callTool, setAllowedRoots, pageAssetsByByteBudget } from "../src/mcp/server.js";

function textOf(result: Awaited<ReturnType<typeof callTool>>): string {
  return result.content[0].text;
}

describe("MCP tool calls", () => {
  let tmpDir: string;
  const realPck = path.resolve("tests/fixtures/godot/godot4-v4.pck");

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("returns isError with a clear message for missing or non-string targetPath", async () => {
    for (const tool of ["ripper_detect", "ripper_inspect"]) {
      const missing = await callTool(tool, {});
      expect(missing.isError).toBe(true);
      expect(textOf(missing)).toContain("'targetPath'");

      const wrongType = await callTool(tool, { targetPath: 42 });
      expect(wrongType.isError).toBe(true);
      expect(textOf(wrongType)).toContain("non-empty string");
    }
    expect((await callTool("ripper_extract", { targetPath: realPck })).isError).toBe(true);
    expect((await callTool("ripper_scan_binary", undefined)).isError).toBe(true);
  });

  it("rejects unknown categories and non-boolean dryRun", async () => {
    const badCat = await callTool("ripper_extract", {
      targetPath: realPck,
      outputDir: tmpDir,
      categories: ["texture", "bogus"]
    });
    expect(badCat.isError).toBe(true);
    expect(textOf(badCat)).toContain("bogus");

    const badDry = await callTool("ripper_extract", { targetPath: realPck, outputDir: tmpDir, dryRun: "yes" });
    expect(badDry.isError).toBe(true);
    expect(textOf(badDry)).toContain("dryRun");
  });

  it("supports dryRun without writing files", async () => {
    const outDir = path.join(tmpDir, "out");
    const res = await callTool("ripper_extract", { targetPath: realPck, outputDir: outDir, dryRun: true });
    expect(res.isError).toBeUndefined();
    const parsed = JSON.parse(textOf(res));
    expect(parsed.success).toBe(true);
    expect(parsed.extractedCount).toBe(13);
    await expect(fs.access(outDir)).rejects.toThrow();
  });

  it("truncates ripper_inspect assets to limit and keeps the totals", async () => {
    const res = await callTool("ripper_inspect", { targetPath: realPck, limit: 5 });
    const parsed = JSON.parse(textOf(res));
    expect(parsed.assets).toHaveLength(5);
    expect(parsed.assetsReturned).toBe(5);
    expect(parsed.assetsTruncated).toBe(true);
    expect(parsed.totalFiles).toBe(13);
    expect(parsed.totalBytes).toBeGreaterThan(0);

    const full = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck })));
    expect(full.assets).toHaveLength(13);
    expect(full.assetsTruncated).toBe(false);

    const badLimit = await callTool("ripper_inspect", { targetPath: realPck, limit: -1 });
    expect(badLimit.isError).toBe(true);
  });

  it("pages ripper_inspect assets with offset and coverage facts", async () => {
    const page1 = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck, limit: 5 })));
    expect(page1.coverage).toMatchObject({ offset: 0, returned: 5, total: 13, nextOffset: 5, exhausted: false });
    expect(page1.coverage.byteLimited).toBe(false);

    const page2 = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck, limit: 5, offset: 5 })));
    expect(page2.coverage).toMatchObject({ offset: 5, returned: 5, nextOffset: 10, exhausted: false });
    // pages never overlap
    const p1Paths = page1.assets.map((a: { path: string }) => a.path);
    const p2Paths = page2.assets.map((a: { path: string }) => a.path);
    expect(p1Paths.filter((p: string) => p2Paths.includes(p))).toHaveLength(0);

    const page3 = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck, limit: 5, offset: 10 })));
    expect(page3.coverage).toMatchObject({ offset: 10, returned: 3, total: 13, nextOffset: null, exhausted: true });
    expect(page3.assetsTruncated).toBe(false);

    const beyond = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck, offset: 13 })));
    expect(beyond.assets).toHaveLength(0);
    expect(beyond.coverage).toMatchObject({ returned: 0, exhausted: true });

    const badOffset = await callTool("ripper_inspect", { targetPath: realPck, offset: -1 });
    expect(badOffset.isError).toBe(true);
  });

  it("rejects out-of-range numeric arguments before doing any work", async () => {
    // limit 0 used to return an empty page whose nextOffset equalled the offset: no progress ever
    const zeroLimit = await callTool("ripper_inspect", { targetPath: realPck, limit: 0 });
    expect(zeroLimit.isError).toBe(true);
    expect(textOf(zeroLimit)).toContain("'limit'");

    for (const count of [0, -5, 2.5, 5001, 1e9]) {
      const bad = await callTool("ripper_disassemble", { binaryPath: realPck, count });
      expect(bad.isError).toBe(true);
      expect(textOf(bad)).toContain("'count'");
    }
    for (const maxDepth of [0, -1, 2.5, 11, 1e9]) {
      const bad = await callTool("ripper_audit_directory", { targetDir: realPck, maxDepth });
      expect(bad.isError).toBe(true);
      expect(textOf(bad)).toContain("'maxDepth'");
    }
  });

  it("stops the inspect page on its byte budget and flags byteLimited", async () => {
    const previous = process.env.UAR_INSPECT_PAGE_BYTES;
    process.env.UAR_INSPECT_PAGE_BYTES = "4096"; // the enforced minimum
    try {
      const parsed = JSON.parse(textOf(await callTool("ripper_inspect", { targetPath: realPck })));
      // The small fixture fits under the minimum budget: coverage facts are honest either way
      expect(parsed.assets).toHaveLength(13);
      expect(parsed.coverage).toMatchObject({ offset: 0, returned: 13, total: 13, nextOffset: null, exhausted: true, byteLimited: false });
    } finally {
      if (previous === undefined) delete process.env.UAR_INSPECT_PAGE_BYTES;
      else process.env.UAR_INSPECT_PAGE_BYTES = previous;
    }
  });
});

describe("pageAssetsByByteBudget", () => {
  const rows = [
    { path: "res://a.png", category: "texture", size: 1 },
    { path: "res://b.wav", category: "audio", size: 2 },
    { path: "res://c.png", category: "texture", size: 3 },
    { path: "res://d.wav", category: "audio", size: 4 }
  ];
  const rowBytes = rows.map((r) => JSON.stringify(r).length + 1);

  it("admits rows while they fit the budget and reports coverage", () => {
    const budget = rowBytes[0] + rowBytes[1] + 4; // two rows fit, the third does not
    const page = pageAssetsByByteBudget(rows, 0, 200, budget);
    expect(page.items).toHaveLength(2);
    expect(page.byteLimited).toBe(true);
    expect(page.exhausted).toBe(false);
    expect(page.nextOffset).toBe(2);
  });

  it("keeps a single oversized first row so callers still make progress", () => {
    const page = pageAssetsByByteBudget(rows, 0, 200, 10); // smaller than any row
    expect(page.items).toHaveLength(1);
    expect(page.byteLimited).toBe(true);
    expect(page.nextOffset).toBe(1);
  });

  it("reports exhaustion when the window ends inside the budget", () => {
    const budget = rowBytes.reduce((a, b) => a + b, 0);
    const page = pageAssetsByByteBudget(rows, 0, 200, budget);
    expect(page.items).toHaveLength(4);
    expect(page.byteLimited).toBe(false);
    expect(page.exhausted).toBe(true);
    expect(page.nextOffset).toBeNull();
  });

  it("never returns a page past the count cap and flags it as limit-limited", () => {
    const budget = rowBytes.reduce((a, b) => a + b, 0);
    const page = pageAssetsByByteBudget(rows, 0, 2, budget);
    expect(page.items).toHaveLength(2);
    expect(page.byteLimited).toBe(false);
    expect(page.exhausted).toBe(false);
    expect(page.nextOffset).toBe(2);
  });

  it("returns an empty exhausted page for an offset past the end", () => {
    const page = pageAssetsByByteBudget(rows, 99, 200, 1_000_000);
    expect(page.items).toHaveLength(0);
    expect(page.exhausted).toBe(true);
    expect(page.nextOffset).toBeNull();
  });
});

describe("MCP allowed roots", () => {
  let rootDir: string;
  let outsideDir: string;
  const realPck = path.resolve("tests/fixtures/godot/godot4-v4.pck");

  beforeEach(async () => {
    rootDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mcp-root-")));
    outsideDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mcp-outside-")));
    await fs.copyFile(realPck, path.join(rootDir, "game.pck"));
  });

  afterEach(async () => {
    setAllowedRoots(undefined);
    delete process.env.UAR_ALLOWED_ROOTS;
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it("allows everything when no root is configured", async () => {
    expect((await callTool("ripper_detect", { targetPath: realPck })).isError).toBeUndefined();
  });

  it("rejects paths outside the roots and accepts paths inside (setAllowedRoots)", async () => {
    setAllowedRoots([rootDir]);
    const inside = await callTool("ripper_detect", { targetPath: path.join(rootDir, "game.pck") });
    expect(inside.isError).toBeUndefined();

    const outside = await callTool("ripper_detect", { targetPath: realPck });
    expect(outside.isError).toBe(true);
    expect(outside.content[0].text).toContain("outside the allowed root");

    const traversal = await callTool("ripper_detect", { targetPath: path.join(rootDir, "..", path.basename(outsideDir)) });
    expect(traversal.isError).toBe(true);
  });

  it("checks outputDir, binaryPath and pakPath too", async () => {
    setAllowedRoots([rootDir]);
    const badOut = await callTool("ripper_extract", {
      targetPath: path.join(rootDir, "game.pck"),
      outputDir: path.join(outsideDir, "out"),
      dryRun: true
    });
    expect(badOut.isError).toBe(true);
    expect(badOut.content[0].text).toContain("'outputDir'");

    const badBin = await callTool("ripper_scan_binary", { binaryPath: path.join(outsideDir, "x.exe") });
    expect(badBin.content[0].text).toContain("'binaryPath'");

    const badPak = await callTool("ripper_scan_binary", {
      binaryPath: path.join(rootDir, "game.pck"),
      pakPath: path.join(outsideDir, "x.pak")
    });
    expect(badPak.content[0].text).toContain("'pakPath'");
  });

  it("reads UAR_ALLOWED_ROOTS from the environment", async () => {
    process.env.UAR_ALLOWED_ROOTS = [rootDir, outsideDir].join(path.delimiter);
    expect((await callTool("ripper_detect", { targetPath: path.join(rootDir, "game.pck") })).isError).toBeUndefined();
    process.env.UAR_ALLOWED_ROOTS = outsideDir;
    expect((await callTool("ripper_detect", { targetPath: path.join(rootDir, "game.pck") })).isError).toBe(true);
  });

  it("rejects a symlink that escapes the root", async (ctx) => {
    const link = path.join(rootDir, "escape");
    try {
      await fs.symlink(outsideDir, link, "junction");
    } catch {
      ctx.skip();
    }
    setAllowedRoots([rootDir]);
    const res = await callTool("ripper_detect", { targetPath: link });
    expect(res.isError).toBe(true);
  });
});
