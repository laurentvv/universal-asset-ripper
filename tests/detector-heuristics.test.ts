import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { EngineDetector } from "../src/core/detector/engine-detector.js";
import { UnityBundleParser } from "../src/parsers/unity/bundle-parser.js";
import { UnrealAdapter } from "../src/adapters/unreal-adapter.js";
import { UnityAdapter } from "../src/adapters/unity-adapter.js";
import { PeResourceParser } from "../src/parsers/pe/pe-resource-parser.js";
import { minimalPe } from "./helpers/minimal-pe.js";

describe("Detector false-positive guards", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "detector-fp-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("does not treat a Chromium/Electron .pak file as Unreal", async () => {
    const pak = path.join(tmpDir, "resources.pak");
    await fs.writeFile(pak, Buffer.alloc(4096, 7));

    const result = await EngineDetector.detect(pak);
    expect(result.engine).not.toBe("unreal");
    expect(result.engine).toBe("unknown");
  });

  it("does not detect an engine from generic *_Data / Content / Engine folders alone", async () => {
    const dir = path.join(tmpDir, "app");
    await fs.mkdir(path.join(dir, "myapp_data"), { recursive: true });
    await fs.mkdir(path.join(dir, "Content"));
    await fs.mkdir(path.join(dir, "Engine"));

    const result = await EngineDetector.detect(dir);
    expect(result.engine).toBe("unknown");
    expect(await new UnrealAdapter().canHandle(dir)).toBe(false);
    expect(await new UnityAdapter().canHandle(dir)).toBe(false);
  });

  it("treats an Electron executable beside a (here unreadable) resources.pak as the electron engine, never Unreal", async () => {
    const dir = path.join(tmpDir, "electronapp");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "app.exe"), minimalPe());
    await fs.writeFile(path.join(dir, "resources.pak"), Buffer.alloc(4096, 3));

    const result = await EngineDetector.detect(dir);
    expect(result.engine).toBe("electron");
    expect(result.details.framework).toBe("Electron");
    expect(result.details.markersFound.some((m) => m.includes("Unreal"))).toBe(false);
  });

  it("flags Electron when only resources/app.asar sits next to a PE", async () => {
    await fs.mkdir(path.join(tmpDir, "resources"));
    await fs.writeFile(path.join(tmpDir, "resources", "app.asar"), "asar");
    const exe = path.join(tmpDir, "app.exe");
    await fs.writeFile(exe, minimalPe());

    expect((await PeResourceParser.parse(exe))?.framework).toBe("Electron");
  });

  it("does not inherit a sibling directory's engine for an unrelated single file", async () => {
    await fs.writeFile(path.join(tmpDir, "UnityPlayer.dll"), "FAKE_UNITY_DLL");
    const other = path.join(tmpDir, "notes.bin");
    await fs.writeFile(other, Buffer.alloc(256, 1));

    const result = await EngineDetector.detect(other);
    expect(result.engine).toBe("unknown");
  });

  it("lets a game executable inherit the engine of its own _Data folder", async () => {
    const dataDir = path.join(tmpDir, "Game_Data");
    await fs.mkdir(dataDir);
    await fs.writeFile(path.join(dataDir, "globalgamemanagers"), "GGM");
    await fs.writeFile(path.join(tmpDir, "UnityPlayer.dll"), "FAKE_UNITY_DLL");
    const exe = path.join(tmpDir, "Game.exe");
    await fs.writeFile(exe, "not a PE");

    const result = await EngineDetector.detect(exe);
    expect(result.engine).toBe("unity");
    expect(result.targetPath).toBe(exe);
  });

  /** UnityFS bundle header as Unity writes it (archive-layout builds ship it as <Game>_Data/data.unity3d) */
  function unityFsHeader(): Buffer {
    return Buffer.concat([
      Buffer.from("UnityFS\0"),
      Buffer.from([0, 0, 0, 6]),
      Buffer.from("5.x.x\0"),
      Buffer.from("2017.4.40f1\0"),
      Buffer.alloc(64)
    ]);
  }

  it("recognises the archive layout: data.unity3d inside <Game>_Data corroborates Unity (folder and exe)", async () => {
    const gameDir = path.join(tmpDir, "Hollow");
    const dataDir = path.join(gameDir, "Hollow_Data");
    await fs.mkdir(dataDir, { recursive: true });
    const exe = path.join(gameDir, "Hollow.exe");
    await fs.writeFile(exe, minimalPe());
    await fs.writeFile(path.join(dataDir, "data.unity3d"), unityFsHeader());
    await fs.writeFile(path.join(dataDir, "sharedassets0.assets"), Buffer.alloc(64));

    // Used to fall through to the generic PE fallback: pe-software / 0.95
    const folder = await EngineDetector.detect(gameDir);
    expect(folder.engine).toBe("unity");
    expect(folder.details.markersFound).toContain("data.unity3d");
    expect((await EngineDetector.detect(exe)).engine).toBe("unity");
  });

  it("detects Unity when the target is the <Game>_Data folder itself", async () => {
    const dataDir = path.join(tmpDir, "Game_Data");
    await fs.mkdir(dataDir);
    await fs.writeFile(path.join(dataDir, "globalgamemanagers"), "GGM");

    // Used to answer unknown (only a sibling *_Data folder was looked into)
    const result = await EngineDetector.detect(dataDir);
    expect(result.engine).toBe("unity");
    expect(result.targetPath).toBe(dataDir);
  });

  it("flags IL2CPP when the target is the <Game>_Data folder holding il2cpp_data", async () => {
    const dataDir = path.join(tmpDir, "Il2cpp_Data");
    await fs.mkdir(path.join(dataDir, "il2cpp_data"), { recursive: true });
    await fs.writeFile(path.join(dataDir, "globalgamemanagers"), "GGM");

    const result = await EngineDetector.detect(dataDir);
    expect(result.engine).toBe("unity");
    expect(result.details.isIL2CPP).toBe(true);
  });
});

describe("UnityBundleParser", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "unity-bundle-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("returns the second string of a UnityFS header as the engine version", async () => {
    const p = path.join(tmpDir, "t.unity3d");
    const hdr = Buffer.concat([
      Buffer.from("UnityFS\0"),
      Buffer.from([0, 0, 0, 6]),
      Buffer.from("5.x.x\0"),
      Buffer.from("2021.3.16f1\0"),
      Buffer.alloc(64)
    ]);
    await fs.writeFile(p, hdr);

    const info = await UnityBundleParser.readBundleInfo(p);
    expect(info?.signature).toBe("UnityFS");
    expect(info?.engineVersion).toBe("2021.3.16f1");
    expect(info?.minPlayerVersion).toBe("5.x.x");
  });

  it("does not classify a PNG as a Unity SerializedFile", async () => {
    const png = path.resolve("tests/fixtures/scripts/icon.png");
    expect(await UnityBundleParser.readBundleInfo(png)).toBeNull();
  });

  it("accepts a SerializedFile only when the stored file size matches (v17 and v22)", async () => {
    const v17 = Buffer.alloc(128);
    v17.writeUInt32BE(40, 0); // metadata size
    v17.writeUInt32BE(128, 4); // file size
    v17.writeUInt32BE(17, 8); // version
    v17.writeUInt32BE(64, 12); // data offset
    const good = path.join(tmpDir, "level0");
    await fs.writeFile(good, v17);
    expect((await UnityBundleParser.readBundleInfo(good))?.formatVersion).toBe(17);

    v17.writeUInt32BE(9999, 4);
    const bad = path.join(tmpDir, "level1");
    await fs.writeFile(bad, v17);
    expect(await UnityBundleParser.readBundleInfo(bad)).toBeNull();

    const v22 = Buffer.alloc(128);
    v22.writeUInt32BE(22, 8);
    // v22+: endian byte + 3 reserved zero bytes, then metadataSize u32, fileSize i64, dataOffset i64
    v22.writeUInt32BE(40, 20);
    v22.writeBigUInt64BE(128n, 24);
    v22.writeBigUInt64BE(64n, 32);
    const p22 = path.join(tmpDir, "level2");
    await fs.writeFile(p22, v22);
    expect((await UnityBundleParser.readBundleInfo(p22))?.formatVersion).toBe(22);

    // The same file with a non-zero reserved byte is not a SerializedFile
    const bad22 = Buffer.from(v22);
    bad22[19] = 1;
    const p22bad = path.join(tmpDir, "level3");
    await fs.writeFile(p22bad, bad22);
    expect(await UnityBundleParser.readBundleInfo(p22bad)).toBeNull();
  });

  it("reads real Unity 2020.2+ serialized files (v22+ 64-bit header fields at 20/24/32)", async () => {
    // Layout of UnityPy SerializedFile.read_header / AssetStudio SerializedFile.ReadHeader: every
    // real globalgamemanagers / sharedassets / level file of Unity 2020.2+ was rejected before.
    const size = 128;
    const v22 = Buffer.alloc(size);
    v22.writeUInt32BE(size, 4); // legacy u32 (kept by Unity)
    v22.writeUInt32BE(22, 8);
    v22.writeUInt32BE(64, 12);
    v22[16] = 1; // endian byte
    v22.writeUInt32BE(40, 20);
    v22.writeBigUInt64BE(BigInt(size), 24);
    v22.writeBigUInt64BE(64n, 32);
    const p = path.join(tmpDir, "globalgamemanagers");
    await fs.writeFile(p, v22);

    const info = await UnityBundleParser.readBundleInfo(p);
    expect(info?.signature).toBe("SerializedFile");
    expect(info?.formatVersion).toBe(22);
    expect((await EngineDetector.detect(p)).engine).toBe("unity");
  });
});
