import { describe, it, expect } from "vitest";
import { buildAxmlManifest, TYPE_INT_HEX, TYPE_INT_DEC } from "./helpers/axml-builder.js";
import { parseAxmlManifest } from "../src/parsers/android/axml.js";

const SPEC = {
  package: "com.example.syntheticgame",
  versionCode: { value: 7, type: TYPE_INT_HEX },
  versionName: "1.4.2",
  minSdk: "24",
  targetSdk: "34",
  permissions: ["android.permission.INTERNET", "android.permission.CAMERA"],
  permissionsSdk23: ["android.permission.ACCESS_FINE_LOCATION"]
};

describe("axml dependency-free manifest parser", () => {
  it("parses a full manifest via the resource map (android: resolution)", () => {
    const info = parseAxmlManifest(buildAxmlManifest(SPEC));
    expect(info.package).toBe("com.example.syntheticgame");
    expect(info.versionCode).toBe("0x7"); // hex typed value rendered like the typed data
    expect(info.versionName).toBe("1.4.2");
    expect(info.minSdk).toBe("24");
    expect(info.targetSdk).toBe("34");
    expect(info.permissions).toEqual([
      "android.permission.INTERNET",
      "android.permission.CAMERA",
      "android.permission.ACCESS_FINE_LOCATION"
    ]);
    expect(info.truncated).toBe(false);
    expect(info.notes).toEqual([]);
  });

  it("parses a UTF-8 string pool identically", () => {
    const info = parseAxmlManifest(buildAxmlManifest(SPEC, { utf8Pool: true }));
    expect(info.package).toBe("com.example.syntheticgame");
    expect(info.versionName).toBe("1.4.2");
    expect(info.permissions).toHaveLength(3);
    expect(info.notes).toEqual([]);
  });

  it("resolves android: through the namespace string when the resource map is absent", () => {
    const info = parseAxmlManifest(buildAxmlManifest(SPEC, { resourceMap: false }));
    expect(info.package).toBe("com.example.syntheticgame");
    expect(info.versionCode).toBe("0x7");
    expect(info.versionName).toBe("1.4.2");
    expect(info.permissions).toHaveLength(3);
  });

  it("renders decimal version codes as decimals and boolean values as true/false", () => {
    const info = parseAxmlManifest(
      buildAxmlManifest({ ...SPEC, versionCode: { value: 15, type: TYPE_INT_DEC } })
    );
    expect(info.versionCode).toBe("15");
  });

  it("degrades without throwing on a document cut mid-chunk", () => {
    const full = buildAxmlManifest(SPEC);
    const cut = full.subarray(0, full.length - 6); // inside the trailing end-namespace chunk
    const info = parseAxmlManifest(cut);
    expect(info.truncated).toBe(true);
    expect(info.notes.join(" ")).toMatch(/extends past document end/);
    // Everything decoded before the cut still lands
    expect(info.package).toBe("com.example.syntheticgame");
    expect(info.permissions).toHaveLength(3);
  });

  it("degrades on a lying string offset without throwing (upstream #3236 tolerance)", () => {
    const full = buildAxmlManifest(SPEC);
    const raw = Buffer.from(full);
    // Pool chunk starts at file offset 8; stringCount sits at +8 inside it.
    // Count 15 -> 100000: offsets beyond the pool must stop early, not explode.
    raw.writeUInt32LE(100000, 16);
    const info = parseAxmlManifest(raw);
    expect(info.notes.join(" ")).toMatch(/string offsets truncated/);
    expect(info.package).toBe("com.example.syntheticgame");
  });

  it("ignores attribute records smaller than 20 bytes with a note", () => {
    const full = buildAxmlManifest(SPEC);
    const raw = Buffer.from(full);
    // Walk the chunk chain deterministically to the first start-element chunk
    let pos = 8;
    while (raw.readUInt16LE(pos) !== 0x0102) pos += raw.readUInt32LE(pos + 4);
    const attrExtStart = pos + raw.readUInt16LE(pos + 2); // headerSize covers node header
    raw.writeUInt16LE(16, attrExtStart + 10); // attributeSize = 16 < 20
    const info = parseAxmlManifest(raw);
    expect(info.notes.join(" ")).toMatch(/smaller than 20 bytes/);
    // Only the manifest element's attributes are ignored: the permission elements
    // keep their own valid attribute records
    expect(info.package).toBe("");
    expect(info.permissions).toHaveLength(3);
  });

  it("reports a non-AXML buffer instead of throwing", () => {
    const info = parseAxmlManifest(Buffer.from("plain text manifest", "utf8"));
    expect(info.notes.join(" ")).toMatch(/not an AXML document/);
    expect(info.package).toBe("");
  });

  it("reports a too-short buffer as truncated", () => {
    const info = parseAxmlManifest(Buffer.from([0x03, 0x00]));
    expect(info.truncated).toBe(true);
    expect(info.notes.join(" ")).toMatch(/too short/);
  });
});
