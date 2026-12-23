import * as fs from "node:fs/promises";
import type { EngineType } from "../types/index.js";

/**
 * Truncated-input reporting, ported from the vendored rea engine's failure model
 * (rea/src/domain/targetFailure.ts): a file whose leading bytes are a strict prefix
 * of a known magic is recognized-but-truncated, never plain "unknown". Each probe
 * carries the available/required byte counts so callers can re-acquire the right
 * amount of data instead of padding or cutting bytes.
 */

/**
 * Strict prefix test: the bytes are shorter than the magic and match its leading bytes.
 * An empty input matches every magic and so is no evidence of any format: it never counts.
 */
export function endsInsideMagic(bytes: Buffer, magic: Buffer): boolean {
  return bytes.length > 0 && bytes.length < magic.length && magic.subarray(0, bytes.length).equals(bytes);
}

async function readFilePrefix(filePath: string, maxLength: number): Promise<Buffer> {
  const handle = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(maxLength);
    const { bytesRead } = await handle.read(buf, 0, maxLength, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export interface TruncatedFormatProbe {
  engine: EngineType;
  /** Human format label, e.g. "Godot PCK" */
  format: string;
  detail: string;
  availableBytes: number;
  requiredBytes: number;
}

const GDPC_MAGIC = Buffer.from([0x47, 0x44, 0x50, 0x43]); // "GDPC"
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // "PK\003\004"
const UNITYFS_MAGIC = Buffer.from([0x55, 0x6e, 0x69, 0x74, 0x79, 0x46, 0x53, 0x00]); // "UnityFS\0"

/**
 * Full PCK header the parser needs before it can trust an index, per format version:
 * the interpreted fields + the 16 reserved u32 + the file_count u32 (84/96/104 + 4).
 * A file cut before this is truncated, never a "valid" PCK with an empty file list.
 */
export function godotPckHeaderBytes(formatVersion: number): number {
  if (formatVersion >= 3) return 108;
  if (formatVersion >= 2) return 100;
  return 88;
}

/**
 * Cheap leading-signal probes for the formats whose magic sits at offset 0 (or whose
 * version field is a recognizable prefix). Only called when every full parser declined,
 * so a hit is truncated-before-unrecognized — the rea engine's ordering.
 * Trailing-magic formats (Unreal .pak footer) are deliberately not probed: a file cut
 * there shows no signature bytes at all, and guessing would create false positives.
 */
export async function probeTruncatedFormat(filePath: string): Promise<TruncatedFormatProbe | null> {
  let prefix: Buffer;
  try {
    prefix = await readFilePrefix(filePath, 8);
  } catch {
    return null;
  }

  // Godot PCK cut inside its four-byte GDPC magic, or a valid magic whose header is cut
  if (endsInsideMagic(prefix, GDPC_MAGIC)) {
    return {
      engine: "godot",
      format: "Godot PCK",
      detail: "ends inside its four-byte GDPC magic",
      availableBytes: prefix.length,
      requiredBytes: GDPC_MAGIC.length
    };
  }
  if (prefix.length >= 4 && prefix.readUInt32LE(0) === 0x43504447) {
    if (prefix.length < 8) {
      return {
        engine: "godot",
        format: "Godot PCK",
        detail: "ends before its format version field",
        availableBytes: prefix.length,
        requiredBytes: 8
      };
    }
    const formatVersion = prefix.readUInt32LE(4);
    if (formatVersion >= 1 && formatVersion <= 4) {
      const stat = await fs.stat(filePath);
      const required = godotPckHeaderBytes(formatVersion);
      if (stat.size < required) {
        return {
          engine: "godot",
          format: "Godot PCK",
          detail: `format v${formatVersion} header needs ${required} bytes`,
          availableBytes: stat.size,
          requiredBytes: required
        };
      }
    }
  }

  // APK cut inside its four-byte ZIP signature
  if (endsInsideMagic(prefix, ZIP_MAGIC)) {
    return {
      engine: "android",
      format: "APK",
      detail: "ends inside its four-byte ZIP signature",
      availableBytes: prefix.length,
      requiredBytes: ZIP_MAGIC.length
    };
  }

  // Unity bundle cut inside its signature (before the terminator byte)
  if (endsInsideMagic(prefix, UNITYFS_MAGIC)) {
    return {
      engine: "unity",
      format: "UnityFS",
      detail: "ends inside its eight-byte UnityFS signature",
      availableBytes: prefix.length,
      requiredBytes: UNITYFS_MAGIC.length
    };
  }

  // Chromium data pack: plausible version field, cut before the 12-byte header the reader needs.
  // The cut test uses the real file size, not the 8-byte prefix read: a full-length header that
  // merely fails to parse is malformed, never truncated.
  if (prefix.length >= 4) {
    const version = prefix.readUInt32LE(0);
    if (version === 3 || version === 4 || version === 5) {
      const stat = await fs.stat(filePath);
      if (stat.size < 12) {
        return {
          engine: "electron",
          format: "Chromium PAK",
          detail: `recognized v${version} header needs 12 bytes`,
          availableBytes: stat.size,
          requiredBytes: 12
        };
      }
    }
  }

  return null;
}

/** The recovery notes the rea engine attaches to truncated targets */
export function truncatedRecoveryNotes(probe: TruncatedFormatProbe): string[] {
  return [
    `Truncated ${probe.format}: ${probe.detail} (available ${probe.availableBytes} / required ${probe.requiredBytes} bytes).`,
    "Re-acquire the complete file and retry; do not pad or cut the bytes."
  ];
}
