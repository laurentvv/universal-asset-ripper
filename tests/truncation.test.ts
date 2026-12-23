import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { EngineDetector } from "../src/core/detector/engine-detector.js";
import { endsInsideMagic } from "../src/utils/truncation.js";

// Truncated-input reporting: a file whose leading bytes are a strict prefix of a known
// magic is recognized-but-truncated (ported from the vendored rea engine), never a
// silent "Files indexed: 0" or a bare "unknown".

describe("endsInsideMagic", () => {
  const magic = Buffer.from([1, 2, 3, 4]);

  it("matches strict prefixes shorter than the magic", () => {
    expect(endsInsideMagic(Buffer.from([1]), magic)).toBe(true);
    expect(endsInsideMagic(Buffer.from([1, 2, 3]), magic)).toBe(true);
  });

  it("rejects empty, full-length, mismatching and overflowing inputs", () => {
    // An empty file is a prefix of every magic: claiming a format for it would be a guess
    expect(endsInsideMagic(Buffer.from([]), magic)).toBe(false);
    expect(endsInsideMagic(Buffer.from([1, 2, 3, 4]), magic)).toBe(false);
    expect(endsInsideMagic(Buffer.from([9, 9]), magic)).toBe(false);
    expect(endsInsideMagic(Buffer.from([1, 2, 3, 4, 5]), magic)).toBe(false);
  });
});

describe("truncated format detection", () => {
  let tmpDir: string;
  const validPck = path.resolve("tests/fixtures/godot/godot4-v4.pck");

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "trunc-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function write(name: string, bytes: Buffer): Promise<string> {
    const p = path.join(tmpDir, name);
    await fs.writeFile(p, bytes);
    return p;
  }

  it.each([1, 2, 3])("reports a Godot PCK cut to %i magic bytes as truncated", async (n) => {
    const p = await write("cut.pck", Buffer.from("GDPC", "ascii").subarray(0, n));
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("godot");
    expect(res.details.truncated).toBe(true);
    expect(res.containerType).toBe("Truncated Godot PCK");
    expect(res.details.notes?.join(" ")).toContain(`available ${n} / required 4 bytes`);
  });

  it("reports a Godot PCK header cut before its format version field", async () => {
    const p = await write("short.pck", Buffer.concat([Buffer.from("GDPC", "ascii"), Buffer.from([1, 2, 3])]));
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("godot");
    expect(res.details.truncated).toBe(true);
    expect(res.details.notes?.join(" ")).toContain("ends before its format version field");
  });

  it("reports a v3 PCK whose header is cut between the magic and the full index header", async () => {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x43504447, 0); // GDPC
    header.writeUInt32LE(3, 4); // format version
    const p = await write("v3cut.pck", header);
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("godot");
    expect(res.details.truncated).toBe(true);
    // The parser only trusts a complete header (fields + 16 reserved u32 + file_count = 108)
    expect(res.details.notes?.join(" ")).toContain("format v3 header needs 108 bytes");
    expect(res.details.notes?.join(" ")).toContain("available 30 / required 108 bytes");
  });

  it.each([
    { bytes: Buffer.from([0x50]), size: 1, via: "probe" },
    { bytes: Buffer.from("PK", "ascii"), size: 2, via: "detector" },
    { bytes: Buffer.from("PK\x03", "ascii"), size: 3, via: "detector" }
  ])("reports an APK cut inside its four-byte ZIP signature ($size bytes) as truncated", async ({ bytes, size }) => {
    const p = await write("partial.apk", bytes);
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("android");
    expect(res.details.truncated).toBe(true);
    expect(res.containerType).toContain("Truncated");
    expect(res.details.notes?.join(" ")).toContain(`available ${size} / required 4 bytes`);
  });

  it("reports a Unity bundle cut inside its signature as truncated", async () => {
    const p = await write("cut.unity3d", Buffer.from("UnityFS", "ascii"));
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("unity");
    expect(res.details.truncated).toBe(true);
    expect(res.details.notes?.join(" ")).toContain("available 7 / required 8 bytes");
  });

  it("reports a Chromium PAK with a plausible version but a cut header as truncated", async () => {
    const bytes = Buffer.alloc(10);
    bytes.writeUInt32LE(5, 0);
    const p = await write("resources.pak", bytes);
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("electron");
    expect(res.details.truncated).toBe(true);
    expect(res.details.notes?.join(" ")).toContain("available 10 / required 12 bytes");
  });

  it.each(["empty.pck", "empty.apk", "empty.bin", "empty.unity3d"])(
    "keeps an empty file (%s) unknown: no bytes, no format evidence",
    async (name) => {
      const p = await write(name, Buffer.alloc(0));
      const res = await EngineDetector.detect(p);
      expect(res.engine).toBe("unknown");
      expect(res.details.truncated).toBeUndefined();
      expect(res.containerType).toBeUndefined();
    }
  );

  it("keeps plain garbage small files unknown without a truncation claim", async () => {
    const p = await write("junk.bin", Buffer.from([9, 7, 3, 1, 5]));
    const res = await EngineDetector.detect(p);
    expect(res.engine).toBe("unknown");
    expect(res.details.truncated).toBeUndefined();
  });

  it("does not flag a complete valid PCK as truncated", async () => {
    const res = await EngineDetector.detect(validPck);
    expect(res.engine).toBe("godot");
    expect(res.confidence).toBeGreaterThan(0.9);
    expect(res.details.truncated).toBeUndefined();
  });
});
