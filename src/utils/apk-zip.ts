import * as fs from "node:fs/promises";
import * as zlib from "node:zlib";

/**
 * Dependency-free zip central-directory reader for the Android lane.
 *
 * Reads the archive structurally (EOCD scan, central directory walk, local header
 * validation) instead of spawning an external tool. Entry policy mirrors the
 * upstream Apktool zip layer (iBotPeaches/Apktool, Apache-2.0, brut.j.zip/ZipArchive):
 * directory entries are skipped and duplicate names resolve last-wins.
 * Classic zips only; a zip64 container is reported honestly rather than misread.
 */

export interface ZipEntryInfo {
  name: string;
  /** Uncompressed size declared by the central directory */
  size: number;
  compressedSize: number;
  /** 0 = stored, 8 = deflate */
  method: number;
}

export interface ZipDirectory {
  /** File entries (directories excluded), last-wins on duplicates, sorted by name */
  entries: ZipEntryInfo[];
  /** Names that appeared more than once in the central directory (last one wins) */
  duplicateNames: string[];
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
const CENTRAL_FIXED_SIZE = 46;
const LOCAL_FIXED_SIZE = 30;
/** Scan window for the EOCD: max comment (64 KiB) + fixed record */
const EOCD_SCAN_WINDOW = 64 * 1024 + EOCD_MIN_SIZE;
const UTF8_NAME_FLAG = 0x0800;

export class ZipStructureError extends Error {}

interface CentralEntry extends ZipEntryInfo {
  localHeaderOffset: number;
}

function decodeName(buf: Buffer, start: number, length: number, flags: number): string {
  return buf.toString(flags & UTF8_NAME_FLAG ? "utf8" : "latin1", start, start + length);
}

/**
 * Walk the central directory and return one entry per unique name (last wins,
 * like upstream ZipArchive) plus the list of duplicated names for honest reporting.
 * Bounds are checked on every field: a truncated or hostile directory raises
 * ZipStructureError instead of returning partial data.
 */
async function readCentralDirectory(filePath: string): Promise<{
  entries: CentralEntry[];
  duplicateNames: string[];
}> {
  const buf = await fs.readFile(filePath);
  const bufLen = buf.length;

  // Locate the EOCD: scan backwards over the comment window, first match whose
  // fixed fields are self-consistent wins. A signature-valid candidate with insane
  // central-directory pointers is remembered so the error can be specific.
  const scanStart = Math.max(0, bufLen - EOCD_SCAN_WINDOW);
  let eocd = -1;
  let rejected: string | null = null;
  for (let pos = bufLen - EOCD_MIN_SIZE; pos >= scanStart; pos--) {
    if (buf.readUInt32LE(pos) !== EOCD_SIGNATURE) continue;
    const cdSize = buf.readUInt32LE(pos + 12);
    const cdOffset = buf.readUInt32LE(pos + 16);
    // 0xffffffff marks zip64 extended values — not supported, say so
    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      rejected = "zip64 container: not supported by the dependency-free reader";
      continue;
    }
    if (cdOffset + cdSize <= pos) {
      eocd = pos;
      break;
    }
    rejected = `central directory points past the record (offset ${cdOffset} + size ${cdSize} vs file ${bufLen})`;
  }
  if (eocd < 0) {
    throw new ZipStructureError(
      rejected ?? "no end-of-central-directory record found (truncated or not a zip)"
    );
  }

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdSize = buf.readUInt32LE(eocd + 12);
  if (cdOffset + cdSize > bufLen) {
    throw new ZipStructureError(
      `central directory extends past end of file (offset ${cdOffset} + size ${cdSize} > ${bufLen})`
    );
  }

  const byName = new Map<string, CentralEntry>();
  const duplicateNames: string[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + CENTRAL_FIXED_SIZE > bufLen) {
      throw new ZipStructureError(`central directory truncated at entry ${i} (offset ${pos})`);
    }
    if (buf.readUInt32LE(pos) !== CENTRAL_SIGNATURE) {
      throw new ZipStructureError(`bad central directory entry signature at offset ${pos}`);
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = decodeName(buf, pos + CENTRAL_FIXED_SIZE, nameLen, flags);
    pos += CENTRAL_FIXED_SIZE + nameLen + extraLen + commentLen;
    if (pos > bufLen) {
      throw new ZipStructureError("central directory entry extends past end of file");
    }
    if (name.endsWith("/")) continue; // directory entry: not a file
    if (byName.has(name)) {
      if (!duplicateNames.includes(name)) duplicateNames.push(name);
    }
    // Last wins, matching the upstream Apktool ZipArchive policy
    byName.set(name, { name, size, compressedSize, method, localHeaderOffset });
  }

  const entries = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, duplicateNames };
}

/**
 * Read one entry's uncompressed bytes by exact name. The local header is
 * validated and the declared sizes are honored; stored (0) and deflate (8)
 * are supported, anything else is reported rather than guessed.
 */
export async function readZipEntry(filePath: string, entryName: string): Promise<Buffer> {
  const dir = await readCentralDirectory(filePath);
  const entry = dir.entries.find((e) => e.name === entryName);
  if (!entry) {
    throw new ZipStructureError(`entry not found in archive: ${entryName}`);
  }
  return readEntryData(filePath, entry);
}

async function readEntryData(filePath: string, entry: CentralEntry): Promise<Buffer> {
  const handle = await fs.open(filePath, "r");
  try {
    const header = Buffer.alloc(LOCAL_FIXED_SIZE);
    const { bytesRead } = await handle.read(header, 0, LOCAL_FIXED_SIZE, entry.localHeaderOffset);
    if (bytesRead < LOCAL_FIXED_SIZE || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new ZipStructureError(`bad local header for entry ${entry.name} (offset ${entry.localHeaderOffset})`);
    }
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + LOCAL_FIXED_SIZE + nameLen + extraLen;
    if (dataStart + entry.compressedSize > (await handle.stat()).size) {
      throw new ZipStructureError(`entry data extends past end of file: ${entry.name}`);
    }
    const raw = Buffer.alloc(entry.compressedSize);
    await handle.read(raw, 0, entry.compressedSize, dataStart);

    if (entry.method === 0) return raw;
    if (entry.method === 8) {
      const inflated = zlib.inflateRawSync(raw);
      if (inflated.length !== entry.size) {
        throw new ZipStructureError(
          `entry ${entry.name}: inflated size ${inflated.length} does not match declared ${entry.size}`
        );
      }
      return inflated;
    }
    throw new ZipStructureError(`entry ${entry.name}: unsupported compression method ${entry.method}`);
  } finally {
    await handle.close();
  }
}

/**
 * List the archive's file entries without extracting anything:
 * directories excluded, duplicates last-wins, sorted by name.
 */
export async function listZipEntries(filePath: string): Promise<ZipDirectory> {
  const dir = await readCentralDirectory(filePath);
  return {
    entries: dir.entries.map(({ name, size, compressedSize, method }) => ({ name, size, compressedSize, method })),
    duplicateNames: dir.duplicateNames
  };
}
