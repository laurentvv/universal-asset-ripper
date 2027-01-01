import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { buildStoreOnlyZip, writeApkFixture, type ZipEntry } from "./helpers/apk-writer.js";
import { listZipEntries, readZipEntry, ZipStructureError } from "../src/utils/apk-zip.js";

describe("apk-zip dependency-free reader", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "uar-zip-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeZip(name: string, entries: ZipEntry[], comment?: Buffer): Promise<string> {
    const zip = path.join(tmpDir, name);
    await fs.writeFile(zip, buildStoreOnlyZip(entries, comment));
    return zip;
  }

  it("lists entries sorted with directories excluded, and reads stored + deflate back", async () => {
    const zip = await writeApkFixture(path.join(tmpDir, "game.apk"), [
      { name: "res/layout/", data: Buffer.alloc(0) },
      { name: "classes.dex", data: Buffer.from("dex-bytes") },
      { name: "assets/logo.png", data: Buffer.from("png-bytes"), method: 8 }
    ]);
    const dir = await listZipEntries(zip);
    expect(dir.entries.map((e) => e.name)).toEqual(["assets/logo.png", "classes.dex"]);
    expect(dir.duplicateNames).toEqual([]);

    expect((await readZipEntry(zip, "classes.dex")).toString()).toBe("dex-bytes");
    const inflated = await readZipEntry(zip, "assets/logo.png");
    expect(inflated.toString()).toBe("png-bytes");
  });

  it("resolves duplicate entry names last-wins and reports them", async () => {
    const zip = await writeZip("dupes.zip", [
      { name: "AndroidManifest.xml", data: Buffer.from("first") },
      { name: "AndroidManifest.xml", data: Buffer.from("second") }
    ]);
    const dir = await listZipEntries(zip);
    expect(dir.entries).toHaveLength(1);
    expect(dir.duplicateNames).toEqual(["AndroidManifest.xml"]);
    expect((await readZipEntry(zip, "AndroidManifest.xml")).toString()).toBe("second");
  });

  it("reads through a trailing EOCD comment", async () => {
    const zip = await writeZip(
      "comment.zip",
      [{ name: "a.txt", data: Buffer.from("ok") }],
      Buffer.from("signed with apksigner, comment matters")
    );
    expect((await readZipEntry(zip, "a.txt")).toString()).toBe("ok");
  });

  it("fails honestly on a missing entry", async () => {
    const zip = await writeZip("small.zip", [{ name: "a.txt", data: Buffer.from("ok") }]);
    await expect(readZipEntry(zip, "AndroidManifest.xml")).rejects.toThrow(ZipStructureError);
  });

  it("fails honestly when the EOCD is missing (truncated archive)", async () => {
    const zip = await writeZip("cut.zip", [{ name: "a.txt", data: Buffer.from("ok") }]);
    const raw = await fs.readFile(zip);
    await fs.writeFile(zip, raw.subarray(0, raw.length - 10)); // cut into the EOCD
    await expect(listZipEntries(zip)).rejects.toThrow(/end-of-central-directory/);
  });

  it("fails honestly when the central directory points past the file", async () => {
    const zip = await writeZip("badcd.zip", [{ name: "a.txt", data: Buffer.from("ok") }]);
    const raw = await fs.readFile(zip);
    // Corrupt the EOCD central-directory offset to an out-of-range value
    raw.writeUInt32LE(raw.length + 4096, raw.length - 22 + 16);
    await fs.writeFile(zip, raw);
    await expect(listZipEntries(zip)).rejects.toThrow(/central directory/);
  });

  it("rejects unsupported compression methods instead of guessing", async () => {
    const zip = await writeZip("bzip.zip", [{ name: "a.txt", data: Buffer.from("ok") }]);
    const raw = await fs.readFile(zip);
    // Layout: [local 30][name 5][data 2][central ...] — corrupt the central method
    // field (offset +10 inside the record) to an exotic value
    const centralAt = 30 + Buffer.byteLength("a.txt") + 2;
    raw.writeUInt16LE(12, centralAt + 10);
    await fs.writeFile(zip, raw);
    await expect(readZipEntry(zip, "a.txt")).rejects.toThrow(/unsupported compression method 12/);
  });
});
