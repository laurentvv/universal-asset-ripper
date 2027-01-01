import { readStringPool } from "./string-pool.js";

/**
 * Dependency-free parser for Android binary resource tables (resources.arsc).
 *
 * Logic ported from iBotPeaches/Apktool (Apache-2.0), BinaryResourceParser +
 * ResConfig + value classes: table/package chunk walk, type chunks with sparse
 * and offset16 entry tables, compact/complex (bag) entries, progressive
 * ResTable_config reads with the full AAPT2-style qualifier building, feature
 * flags, and the honest skips upstream performs (libraries, overlayables,
 * staged aliases).
 *
 * Never throws on malformed content: degradations land in `truncated` / `notes`,
 * matching the container-reporting honesty contract of this repository.
 */

export interface ArscResourceValue {
  /** AAPT2-style config qualifier, "" = default */
  config: string;
  /** Formatted value (string text, @pkg:type/name reference, #aarrggbb, bag summary…) */
  value: string;
}

export interface ArscResource {
  /** Full resource id: pkgId<<24 | typeId<<16 | entryIndex */
  id: number;
  type: string;
  name: string;
  values: ArscResourceValue[];
  /** File paths this resource references (drawable/mipmap/raw files) */
  fileRefs: string[];
}

export interface ArscPackageSummary {
  id: number;
  name: string;
  /** Unique (type, name) resources */
  resources: number;
}

export interface ArscTable {
  packages: ArscPackageSummary[];
  /** Total (resource, config) value tuples parsed */
  entryCount: number;
  /** Sorted unique type names (layout, drawable, string…) */
  typeNames: string[];
  /** Unique resources */
  resourceCount: number;
  /** Entries pointing at files under res/ */
  fileRefEntries: number;
  /** Path → "type/name" for every referenced file (first config wins) */
  fileRefPaths: Map<string, string>;
  resources: ArscResource[];
  truncated: boolean;
  notes: string[];
}

const RES_TABLE_TYPE = 0x0002;
const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;
const RES_TABLE_TYPE_SPEC_TYPE = 0x0202;
const RES_TABLE_LIBRARY_TYPE = 0x0203;
const RES_TABLE_OVERLAYABLE_TYPE = 0x0204;
const RES_TABLE_OVERLAYABLE_POLICY_TYPE = 0x0205;
const RES_TABLE_STAGED_ALIAS_TYPE = 0x0206;
const RES_TABLE_FLAGGED = 0x0207;
const RES_TABLE_FLAG_LIST = 0x0208;

const CHUNK_HEADER_SIZE = 8;
const NO_ENTRY = 0xffffffff;
const NO_ENTRY_OFFSET16 = 0xffff;

// ResTable_type flags
const TYPE_FLAG_SPARSE = 0x01;
const TYPE_FLAG_OFFSET16 = 0x02;

// ResTable_entry flags
const ENTRY_FLAG_COMPLEX = 0x0001;
const ENTRY_FLAG_COMPACT = 0x0008;

// Res_value data types
const TYPE_NULL = 0x00;
const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_FLOAT = 0x04;
const TYPE_DIMENSION = 0x05;
const TYPE_FRACTION = 0x06;
const TYPE_DYNAMIC_REFERENCE = 0x07;
const TYPE_FIRST_INT = 0x10;
const TYPE_LAST_INT = 0x1f;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;
const TYPE_FIRST_COLOR_INT = 0x1c;
const TYPE_LAST_COLOR_INT = 0x1f;

// ResTable_config constants (upstream ResConfig.java)
const MNC_ZERO = 0xffff;
const ORIENTATION_PORT = 0x01;
const ORIENTATION_LAND = 0x02;
const ORIENTATION_SQUARE = 0x03;
const TOUCHSCREEN_NOTOUCH = 0x01;
const TOUCHSCREEN_STYLUS = 0x02;
const TOUCHSCREEN_FINGER = 0x03;
const DENSITY_LOW = 120;
const DENSITY_MEDIUM = 160;
const DENSITY_TV = 213;
const DENSITY_HIGH = 240;
const DENSITY_XHIGH = 320;
const DENSITY_XXHIGH = 480;
const DENSITY_XXXHIGH = 640;
const DENSITY_ANY = 0xfffe;
const DENSITY_NONE = 0xffff;
const KEYBOARD_NOKEYS = 0x01;
const KEYBOARD_QWERTY = 0x02;
const KEYBOARD_12KEY = 0x03;
const NAVIGATION_NONAV = 0x01;
const NAVIGATION_DPAD = 0x02;
const NAVIGATION_TRACKBALL = 0x03;
const NAVIGATION_WHEEL = 0x04;
const MASK_KEYSHIDDEN = 0x03;
const SHIFT_NAVHIDDEN = 2;
const MASK_NAVHIDDEN = 0x03 << SHIFT_NAVHIDDEN;
const MASK_GRAMMATICAL_GENDER = 0x03;
const MASK_SCREENSIZE = 0x0f;
const SHIFT_SCREENLONG = 4;
const MASK_SCREENLONG = 0x03 << SHIFT_SCREENLONG;
const SHIFT_LAYOUTDIR = 6;
const MASK_LAYOUTDIR = 0x03 << SHIFT_LAYOUTDIR;
const MASK_UI_MODE_TYPE = 0x0f;
const SHIFT_UI_MODE_NIGHT = 4;
const MASK_UI_MODE_NIGHT = 0x03 << SHIFT_UI_MODE_NIGHT;
const MASK_SCREENROUND = 0x03;
const MASK_COLOR_MODE_WIDECG = 0x03;
const MASK_COLOR_MODE_HDR = 0x0c;

// Res_value COMPLEX decode (upstream ResPrimitive)
const COMPLEX_UNIT_MASK = 0xf;
const COMPLEX_RADIX_MASK = 0x3;
const COMPLEX_MANTISSA_MASK = 0xffffff;

interface ConfigValues {
  mcc: number;
  mnc: number;
  language: string;
  region: string;
  orientation: number;
  touchscreen: number;
  density: number;
  keyboard: number;
  navigation: number;
  inputFlags: number;
  grammaticalInflection: number;
  screenWidth: number;
  screenHeight: number;
  sdkVersion: number;
  minorVersion: number;
  screenLayout: number;
  uiMode: number;
  smallestScreenWidthDp: number;
  screenWidthDp: number;
  screenHeightDp: number;
  localeScript: string;
  localeVariant: string;
  screenLayout2: number;
  colorMode: number;
  unknown: boolean;
}

const DEFAULT_CONFIG: ConfigValues = {
  mcc: 0,
  mnc: 0,
  language: "",
  region: "",
  orientation: 0,
  touchscreen: 0,
  density: 0,
  keyboard: 0,
  navigation: 0,
  inputFlags: 0,
  grammaticalInflection: 0,
  screenWidth: 0,
  screenHeight: 0,
  sdkVersion: 0,
  minorVersion: 0,
  screenLayout: 0,
  uiMode: 0,
  smallestScreenWidthDp: 0,
  screenWidthDp: 0,
  screenHeightDp: 0,
  localeScript: "",
  localeVariant: "",
  screenLayout2: 0,
  colorMode: 0, // WIDECG_ANY | HDR_ANY
  unknown: false
};

/** Package context: id → name and the per-package type/key string pools */
interface PackageCtx {
  id: number;
  name: string;
  types: Map<number, string>; // type id → type name
}

class Reader {
  private readonly notes: string[] = [];
  private anyTruncated = false;
  private valuePool: Array<string | null> = [];
  private flagNames = new Map<number, string>();
  private readonly packages = new Map<number, PackageCtx>();
  /** resId → resource being accumulated */
  private readonly resources = new Map<number, ArscResource>();
  private entryCount = 0;
  private fileRefEntries = 0;
  private readonly fileRefPaths = new Map<string, string>();
  private invalidConfigEntries = 0;
  private skippedChunks = 0;

  constructor(private readonly buf: Buffer) {}

  private note(message: string): void {
    if (this.notes.length < 200) this.notes.push(message);
  }

  private markTruncated(message: string): void {
    this.anyTruncated = true;
    this.note(message);
  }

  /** Chunk-header validation shared by every walker (upstream ResChunkPullParser.next) */
  private readHeader(pos: number): { type: number; headerSize: number; size: number } | null {
    const buf = this.buf;
    if (pos + CHUNK_HEADER_SIZE > buf.length) return null;
    const type = buf.readUInt16LE(pos);
    const headerSize = buf.readUInt16LE(pos + 2);
    const size = buf.readUInt32LE(pos + 4);
    if (headerSize < CHUNK_HEADER_SIZE || size < headerSize) {
      this.markTruncated(
        `invalid chunk header at 0x${pos.toString(16)} (type=0x${type.toString(16)}, headerSize=${headerSize}, size=${size})`
      );
      return null;
    }
    return { type, headerSize, size };
  }

  parse(): ArscTable {
    const buf = this.buf;
    const empty: ArscTable = {
      packages: [],
      entryCount: 0,
      typeNames: [],
      resourceCount: 0,
      fileRefEntries: 0,
      fileRefPaths: new Map(),
      resources: [],
      truncated: false,
      notes: []
    };
    if (buf.length < CHUNK_HEADER_SIZE) {
      empty.truncated = true;
      empty.notes.push(`file too short for a resource table (${buf.length} bytes)`);
      return empty;
    }
    const header = this.readHeader(0);
    if (!header) {
      empty.truncated = true;
      empty.notes.push(...this.notes);
      return empty;
    }
    if (header.type !== RES_TABLE_TYPE) {
      empty.notes.push(`not a resource table (chunk type 0x${header.type.toString(16)})`);
      return empty;
    }
    if (8 + 4 > header.size) {
      empty.truncated = true;
      empty.notes.push("table header truncated");
      return empty;
    }
    const declaredPackageCount = buf.readUInt32LE(8);

    this.walkChunks(0 + header.headerSize, 0 + header.size, (pos, type, chunkSize, headerSize) => {
      switch (type) {
        case RES_STRING_POOL_TYPE:
          this.parsePoolInto("value", pos, chunkSize, headerSize);
          return true;
        case RES_TABLE_FLAG_LIST:
          this.parseFlagList(pos, chunkSize, headerSize);
          return true;
        case RES_TABLE_PACKAGE_TYPE:
          this.parsePackage(pos, chunkSize, headerSize);
          return true;
        case RES_TABLE_TYPE:
          // A second table chunk is unexpected — skip
          this.skippedChunks++;
          return false;
        default:
          this.skippedChunks++;
          return false;
      }
    });

    if (this.packages.size !== declaredPackageCount) {
      this.note(`unexpected package count: ${this.packages.size} (declared: ${declaredPackageCount})`);
    }
    if (this.skippedChunks > 0) {
      this.note(`${this.skippedChunks} unsupported chunk(s) skipped`);
    }
    if (this.invalidConfigEntries > 0) {
      this.note(`${this.invalidConfigEntries} entries dropped from invalid configs`);
    }

    // Forward references could not resolve during the walk — resolve now that the
    // table is complete; "@ref/0x…" placeholders that still have no target stay as-is
    for (const resource of this.resources.values()) {
      for (const entry of resource.values) {
        if (entry.value.startsWith("@ref/0x")) {
          const id = Number.parseInt(entry.value.slice("@ref/0x".length), 16);
          const target = this.resources.get(id >>> 0);
          if (target) {
            const targetPkg = this.packages.get(id >>> 24);
            const pkgPrefix = targetPkg && targetPkg.id !== (resource.id >>> 24) ? `${targetPkg.name}:` : "";
            entry.value = `@${pkgPrefix}${target.type}/${target.name}`;
          }
        }
      }
    }

    const typeNames = new Set<string>();
    const pkgSummaries: ArscPackageSummary[] = [];
    const perPkg = new Map<number, number>();
    for (const resource of this.resources.values()) {
      typeNames.add(resource.type);
      perPkg.set(resource.id >>> 24, (perPkg.get(resource.id >>> 24) ?? 0) + 1);
    }
    for (const pkg of this.packages.values()) {
      pkgSummaries.push({ id: pkg.id, name: pkg.name, resources: perPkg.get(pkg.id) ?? 0 });
    }
    return {
      packages: pkgSummaries,
      entryCount: this.entryCount,
      typeNames: [...typeNames].sort(),
      resourceCount: this.resources.size,
      fileRefEntries: this.fileRefEntries,
      fileRefPaths: this.fileRefPaths,
      resources: [...this.resources.values()],
      truncated: this.anyTruncated,
      notes: this.notes
    };
  }

  /** Sequential chunk walker over [start, end); `visit` returns whether the chunk was handled */
  private walkChunks(
    start: number,
    end: number,
    visit: (pos: number, type: number, chunkSize: number, headerSize: number) => boolean
  ): void {
    const buf = this.buf;
    let pos = start;
    let guard = 0;
    while (pos + CHUNK_HEADER_SIZE <= end && pos + CHUNK_HEADER_SIZE <= buf.length) {
      // Header bounds check against the enclosing region: a chunk that claims past it ends the walk
      const type = buf.readUInt16LE(pos);
      const headerSize = buf.readUInt16LE(pos + 2);
      const size = buf.readUInt32LE(pos + 4);
      if (headerSize < CHUNK_HEADER_SIZE || size < headerSize) {
        this.markTruncated(
          `invalid chunk header at 0x${pos.toString(16)} (type=0x${type.toString(16)}, headerSize=${headerSize}, size=${size})`
        );
        return;
      }
      if (pos + size > end) {
        this.markTruncated(`chunk at 0x${pos.toString(16)} extends past enclosing chunk end (declared ${size} bytes)`);
        return;
      }
      const handled = visit(pos, type, size, headerSize);
      if (!handled) this.skippedChunks++;
      pos += size;
      // Guard against pathological loops (size is validated above, so this is defensive)
      if (++guard > 100_000) {
        this.markTruncated("chunk walk exceeded 100k chunks; stopping");
        return;
      }
    }
  }

  private parsePoolInto(kind: "value" | "type" | "key", pos: number, chunkSize: number, headerSize: number): void {
    const pool = readStringPool(this.buf, pos, chunkSize, headerSize);
    if (kind === "value") {
      this.valuePool = pool.strings;
    } else {
      this.pendingPools[kind] = pool.strings;
    }
    this.notes.push(...pool.notes);
    if (pool.truncated) this.anyTruncated = true;
  }

  private pendingPools: { type: Array<string | null>; key: Array<string | null> } = { type: [], key: [] };

  private parseFlagList(pos: number, chunkSize: number, headerSize: number): void {
    const count = Math.floor((chunkSize - headerSize) / 4);
    for (let i = 0; i < count; i++) {
      const at = pos + headerSize + i * 4;
      if (at + 4 > this.buf.length) {
        this.markTruncated("flag list extends past end of file");
        return;
      }
      const index = this.buf.readUInt32LE(at);
      // Obfuscators inject fake indexes; only resolvable ones count (upstream)
      const name = this.valuePool[index];
      if (name) this.flagNames.set(index, name);
    }
  }

  private parsePackage(pos: number, chunkSize: number, headerSize: number): void {
    const buf = this.buf;
    if (pos + 8 + 280 > buf.length) {
      this.markTruncated("package header extends past end of file");
      return;
    }
    const id = buf.readUInt32LE(pos + 8);
    // name: 256 bytes of UTF-16 at +12, NUL-terminated
    let name = "";
    for (let i = 0; i < 128; i++) {
      const unit = buf.readUInt16LE(pos + 12 + i * 2);
      if (unit === 0) break;
      name += String.fromCharCode(unit);
    }
    // TypeIdOffset (split apps, upstream @f90f2f8): an extra i32 after the 288-byte
    // ResTable_package when the header is long enough
    this.typeIdOffset = 0;
    if (headerSize >= 288 && pos + 292 <= buf.length) {
      this.typeIdOffset = buf.readInt32LE(pos + 288);
      if (this.typeIdOffset > 0) this.note("type id offset detected (split app): type ids shifted");
    }
    const pkg: PackageCtx = { id, name, types: new Map() };
    this.packages.set(id, pkg);
    this.currentPackage = pkg;
    this.pendingPools = { type: [], key: [] };
    let poolsSeen = 0;

    this.walkChunks(pos + headerSize, pos + chunkSize, (cpos, type, csize, cheaderSize) => {
      switch (type) {
        case RES_STRING_POOL_TYPE: {
          // Inside a package: type strings first, then key strings (upstream order)
          if (poolsSeen === 0) this.parsePoolInto("type", cpos, csize, cheaderSize);
          else this.parsePoolInto("key", cpos, csize, cheaderSize);
          poolsSeen++;
          return true;
        }
        case RES_TABLE_TYPE_SPEC_TYPE:
          this.parseTypeSpec(cpos, csize, cheaderSize);
          return true;
        case RES_TABLE_TYPE_TYPE:
          this.parseType(cpos, csize, cheaderSize);
          return true;
        case RES_TABLE_FLAGGED:
          this.parseFlagged(cpos, csize, cheaderSize);
          return true;
        case RES_TABLE_LIBRARY_TYPE:
          this.note("dynamic reference library skipped (external package ids unresolved)");
          return false;
        case RES_TABLE_OVERLAYABLE_TYPE:
        case RES_TABLE_OVERLAYABLE_POLICY_TYPE:
        case RES_TABLE_STAGED_ALIAS_TYPE:
          return false;
        default:
          return false;
      }
    });
    this.currentPackage = undefined;
  }

  private currentPackage: PackageCtx | undefined;
  private typeIdOffset = 0;

  private parseTypeSpec(pos: number, _chunkSize: number, headerSize: number): void {
    const buf = this.buf;
    const pkg = this.currentPackage;
    if (!pkg) return;
    if (pos + headerSize > buf.length) {
      this.markTruncated("type spec extends past end of file");
      return;
    }
    const id = buf.readUInt8(pos + 8);
    const typeName = this.pendingPools.type[id - 1];
    if (typeName && !pkg.types.has(id)) pkg.types.set(id, typeName);
  }

  /** ResTable_flagged: type chunks gated by a read/write feature flag (#3993) */
  private parseFlagged(pos: number, chunkSize: number, headerSize: number): void {
    const buf = this.buf;
    if (pos + 16 > buf.length) {
      this.markTruncated("flagged chunk extends past end of file");
      return;
    }
    const flagNameIndex = buf.readUInt32LE(pos + 8);
    const flagNegated = buf.readUInt8(pos + 12) !== 0;
    // Obfuscators inject fake flag indexes; only declared ones are honoured (upstream)
    const flagName = this.flagNames.get(flagNameIndex);
    if (flagName === undefined) {
      this.note(`flagged chunk with undeclared feature flag 0x${flagNameIndex.toString(16)} skipped`);
      return;
    }
    this.note(`feature-flagged entries merged (flag: ${flagName}${flagNegated ? ", negated" : ""})`);
    this.walkChunks(pos + headerSize, pos + chunkSize, (cpos, type, csize, cheaderSize) => {
      if (type === RES_TABLE_TYPE_TYPE) {
        this.parseType(cpos, csize, cheaderSize);
        return true;
      }
      return false;
    });
  }

  private parseType(pos: number, chunkSize: number, headerSize: number): void {
    const buf = this.buf;
    const pkg = this.currentPackage;
    if (!pkg) return;
    if (pos + 20 > buf.length) {
      this.markTruncated("type chunk extends past end of file");
      return;
    }
    const rawId = buf.readUInt8(pos + 8);
    const id = rawId - this.typeIdOffset;
    const flags = buf.readUInt8(pos + 9);
    const entryCount = buf.readUInt32LE(pos + 12);
    const entriesStart = buf.readUInt32LE(pos + 16);
    const config = this.parseConfig(pos + 20, headerSize - 20);
    if (config === null) return;
    const typeName = this.pendingPools.type[id - 1] ?? pkg.types.get(id) ?? `type${id}`;
    pkg.types.set(id, typeName);
    const isOffset16 = (flags & TYPE_FLAG_OFFSET16) !== 0;
    const isSparse = (flags & TYPE_FLAG_SPARSE) !== 0;
    const chunkEnd = pos + chunkSize;
    const keyPool = this.pendingPools.key;

    // Collect (offset, index) pairs, excluding NO_ENTRY (upstream: offsets *4 for offset16,
    // sparse pairs of u16 index + u16 offset*4)
    const entries: Array<{ offset: number; index: number }> = [];
    let cursor = pos + headerSize;
    for (let i = 0; i < entryCount; i++) {
      let index: number;
      let offset: number;
      if (isSparse) {
        if (cursor + 4 > buf.length) {
          this.markTruncated("sparse entry offsets extend past end of file");
          return;
        }
        index = buf.readUInt16LE(cursor);
        offset = buf.readUInt16LE(cursor + 2) * 4;
        cursor += 4;
      } else if (isOffset16) {
        index = i;
        if (cursor + 2 > buf.length) {
          this.markTruncated("entry offsets extend past end of file");
          return;
        }
        const raw = buf.readUInt16LE(cursor);
        offset = raw === NO_ENTRY_OFFSET16 ? NO_ENTRY : raw * 4;
        cursor += 2;
      } else {
        index = i;
        if (cursor + 4 > buf.length) {
          this.markTruncated("entry offsets extend past end of file");
          return;
        }
        offset = buf.readUInt32LE(cursor);
        cursor += 4;
      }
      if (offset !== NO_ENTRY) entries.push({ offset, index });
    }

    // Upstream #3778: entries may be unordered — sort by offset, then index; entries
    // sharing an offset end up adjacent and are parsed once, applied to all indexes
    entries.sort((a, b) => a.offset - b.offset || a.index - b.index);

    for (let i = 0; i < entries.length; ) {
      const offset = entries[i].offset;
      let groupEnd = i + 1;
      while (groupEnd < entries.length && entries[groupEnd].offset === offset) groupEnd++;

      const entryStart = pos + entriesStart + offset;
      if (entryStart >= chunkEnd) {
        this.note(`end of chunk hit; skipped remaining ${entries.length - i} entries in type ${typeName}`);
        break;
      }
      const parsed = this.parseEntry(typeName, keyPool, pkg, entryStart, chunkEnd, config);
      if (parsed !== null) {
        for (let j = i; j < groupEnd; j++) {
          this.absorbEntry(pkg, id, typeName, entries[j].index, config, parsed.keyName, parsed.value);
        }
      }
      i = groupEnd;
    }
  }

  /**
   * Parse one entry at `entryStart`. Returns the key name and formatted value,
   * or null when the entry is malformed (upstream #2824: skip, AOSP-style).
   */
  private parseEntry(
    typeName: string,
    keyPool: Array<string | null>,
    pkg: PackageCtx,
    entryStart: number,
    chunkEnd: number,
    config: string
  ): { keyName: string | null; value: string } | null {
    const buf = this.buf;
    if (entryStart + 8 > chunkEnd || entryStart + 8 > buf.length) {
      this.markTruncated("entry extends past end of file");
      return null;
    }
    const size = buf.readUInt16LE(entryStart);
    const flags = buf.readUInt16LE(entryStart + 2);
    let key = buf.readInt32LE(entryStart + 4);
    const isComplex = (flags & ENTRY_FLAG_COMPLEX) !== 0;
    const isCompact = (flags & ENTRY_FLAG_COMPACT) !== 0;
    if (key === -1 && !isCompact) return null; // NO_ENTRY
    if (isCompact) {
      // Compact entry: the data is encoded in the key field, the key index in the
      // size field, and the type in the high byte of flags (upstream parseEntry)
      const type = (flags >>> 8) & 0xff;
      const data = key;
      key = size;
      const value = this.formatItem(pkg, typeName, type, data, false, config);
      return value === null ? null : { keyName: keyPool[key] ?? null, value };
    }
    const keyName = key >= 0 && key < keyPool.length ? (keyPool[key] ?? null) : null;
    if (isComplex) {
      const value = this.formatBag(pkg, typeName, entryStart + 8, chunkEnd);
      return value === null ? null : { keyName, value };
    }
    // Res_value: size u16 (>= 8), res0 u8, type u8, data i32
    if (entryStart + 16 > chunkEnd || entryStart + 16 > buf.length) {
      this.markTruncated("entry value extends past end of file");
      return null;
    }
    const valueSize = buf.readUInt16LE(entryStart + 8);
    const type = buf.readUInt8(entryStart + 11);
    const data = buf.readInt32LE(entryStart + 12);
    if (valueSize < 8) {
      this.note(`entry value size ${valueSize} < 8 in ${typeName}: skipped`);
      return null;
    }
    const value = this.formatItem(pkg, typeName, type, data, false, config);
    return value === null ? null : { keyName, value };
  }

  /** Add (or merge) a resource entry for every index sharing this parsed value */
  private absorbEntry(
    pkg: PackageCtx,
    typeId: number,
    typeName: string,
    index: number,
    config: string,
    keyName: string | null,
    value: string
  ): void {
    const resId = ((pkg.id << 24) | (typeId << 16) | index) >>> 0;
    this.entryCount++;
    if (value.startsWith("@file/")) {
      this.fileRefEntries++;
      const path = value.slice("@file/".length);
      if (!this.fileRefPaths.has(path)) this.fileRefPaths.set(path, `${typeName}/${keyName ?? `0x${index.toString(16)}`}`);
    }
    let resource = this.resources.get(resId);
    if (!resource) {
      resource = { id: resId, type: typeName, name: keyName ?? `0x${index.toString(16)}`, values: [], fileRefs: [] };
      this.resources.set(resId, resource);
    }
    if (keyName !== null && !resource.name.startsWith("0x")) resource.name = keyName;
    if (value.startsWith("@file/")) {
      const path = value.slice("@file/".length);
      if (!resource.fileRefs.includes(path)) resource.fileRefs.push(path);
    }
    resource.values.push({ config, value });
  }

  /** Format a simple typed value; null = malformed (upstream #2824 skip) */
  private formatItem(pkg: PackageCtx, typeName: string, type: number, data: number, inBag: boolean, config: string): string | null {
    // ID resource values are placeholders (upstream ResCustom.ID)
    if (typeName === "id" && (data === 0 || (type !== TYPE_REFERENCE && type !== TYPE_DYNAMIC_REFERENCE))) {
      return "(id)";
    }
    if (type === TYPE_STRING) {
      const str = this.valuePool[data];
      if (str === undefined) {
        this.note(`string value index ${data} out of range in ${typeName}`);
        return null;
      }
      if (str === null || str === "") return str ?? "";
      // A string outside the string type is a file reference (upstream ResFileReference)
      if (!inBag && typeName !== "string") return `@file/${str}`;
      return str;
    }
    switch (type) {
      case TYPE_NULL:
        return data === 0x00000001 ? "(null)" : "";
      case TYPE_REFERENCE:
      case TYPE_DYNAMIC_REFERENCE:
        return this.formatReference(pkg, data);
      case TYPE_ATTRIBUTE:
        return `@attr/0x${(data >>> 0).toString(16)}`;
      case TYPE_FLOAT: {
        const f = Buffer.alloc(4);
        f.writeInt32LE(data);
        return String(f.readFloatLE(0));
      }
      case TYPE_DIMENSION:
      case TYPE_FRACTION:
        return formatComplex(type, data);
      case TYPE_INT_DEC:
        return String(data >>> 0);
      case TYPE_INT_HEX:
        return `0x${(data >>> 0).toString(16)}`;
      case TYPE_INT_BOOLEAN:
        return data !== 0 ? "true" : "false";
      default: {
        if (type >= TYPE_FIRST_COLOR_INT && type <= TYPE_LAST_COLOR_INT) {
          return `#${(data >>> 0).toString(16).padStart(8, "0")}`;
        }
        if (type >= TYPE_FIRST_INT && type <= TYPE_LAST_INT) {
          return String(data >>> 0);
        }
        this.note(`invalid value type 0x${type.toString(16)} in ${typeName} (config "${config}")`);
        return null;
      }
    }
  }

  /** "@pkg:type/name" when resolvable, "@ref/0x…" otherwise */
  private formatReference(pkg: PackageCtx, resId: number): string {
    const target = this.resources.get(resId >>> 0);
    if (target) {
      const targetPkg = this.packages.get(resId >>> 24);
      const pkgPrefix = targetPkg && targetPkg.id !== pkg.id ? `${targetPkg.name}:` : "";
      return `@${pkgPrefix}${target.type}/${target.name}`;
    }
    return `@ref/0x${(resId >>> 0).toString(16)}`;
  }

  /** Bag (complex) entry: parent + name/value maps; summarised as `bag(N items)` */
  private formatBag(pkg: PackageCtx, typeName: string, start: number, chunkEnd: number): string | null {
    const buf = this.buf;
    if (start + 8 > chunkEnd || start + 8 > buf.length) {
      this.markTruncated("bag header extends past end of file");
      return null;
    }
    const count = buf.readUInt32LE(start + 4);
    let cursor = start + 8;
    let malformed = 0;
    for (let i = 0; i < count; i++) {
      // ResTable_map: name ref u32 + Res_value
      if (cursor + 12 > chunkEnd || cursor + 12 > buf.length) {
        this.markTruncated("bag map extends past end of file");
        return null;
      }
      const valueSize = buf.readUInt16LE(cursor + 4);
      if (valueSize < 8) malformed++;
      cursor += 12;
    }
    if (malformed > 0) return null;
    if (typeName === "id") return "(id)";
    return `bag(${count} items)`;
  }

  /** ResTable_config: progressive reads gated by the declared size (upstream parseConfig) */
  private parseConfig(pos: number, available: number): string | null {
    const buf = this.buf;
    if (available < 4 || pos + 4 > buf.length) {
      this.markTruncated("config header extends past end of file");
      return null;
    }
    const size = buf.readUInt32LE(pos);
    if (size < 8) {
      this.note(`config size ${size} < 8: entries of this config dropped`);
      return null;
    }
    if (size > available) {
      this.markTruncated(`config size ${size} exceeds chunk (${available} bytes available)`);
      return null;
    }
    const v: ConfigValues = { ...DEFAULT_CONFIG };
    let configCut = false;
    const at = (offset: number, width: number): number | null => {
      if (offset + width > size) return null; // beyond the declared config: legitimately absent
      if (pos + offset + width > buf.length) {
        configCut = true; // declared to be there but the buffer ends: honest degradation
        return null;
      }
      return width === 1
        ? buf.readUInt8(pos + offset)
        : width === 2
          ? buf.readUInt16LE(pos + offset)
          : buf.readUInt32LE(pos + offset);
    };
    v.mcc = at(4, 2) ?? 0;
    v.mnc = at(6, 2) ?? 0;
    if (size >= 12) {
      v.language = unpackLanguageOrRegion(buf.readUInt8(pos + 8), buf.readUInt8(pos + 9), 0x61);
      v.region = unpackLanguageOrRegion(buf.readUInt8(pos + 10), buf.readUInt8(pos + 11), 0x30);
    }
    if (size >= 14) {
      v.orientation = at(12, 1) ?? 0;
      v.touchscreen = at(13, 1) ?? 0;
    }
    v.density = at(14, 2) ?? 0;
    if (size >= 20) {
      v.keyboard = at(16, 1) ?? 0;
      v.navigation = at(17, 1) ?? 0;
      v.inputFlags = at(18, 1) ?? 0;
      v.grammaticalInflection = at(19, 1) ?? 0;
    }
    if (size >= 28) {
      v.screenWidth = at(20, 2) ?? 0;
      v.screenHeight = at(22, 2) ?? 0;
      v.sdkVersion = at(24, 2) ?? 0;
      v.minorVersion = at(26, 2) ?? 0;
    }
    if (size >= 32) {
      v.screenLayout = at(28, 1) ?? 0;
      v.uiMode = at(29, 1) ?? 0;
      v.smallestScreenWidthDp = at(30, 2) ?? 0;
    }
    if (size >= 36) {
      v.screenWidthDp = at(32, 2) ?? 0;
      v.screenHeightDp = at(34, 2) ?? 0;
    }
    if (size >= 48) {
      v.localeScript = readAscii(buf, pos + 36, 4);
      v.localeVariant = readAscii(buf, pos + 40, 8);
    }
    if (size >= 52) {
      v.screenLayout2 = at(48, 1) ?? 0;
      v.colorMode = at(49, 1) ?? 0;
    }
    if (size > 52) v.unknown = true;
    if (configCut) this.markTruncated("config fields extend past end of file");
    return buildQualifiers(v);
  }
}

function readAscii(buf: Buffer, at: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    if (at + i >= buf.length) break;
    const b = buf.readUInt8(at + i);
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

/** Unpack the packed 2-byte language/region encoding (upstream unpackLanguageOrRegion);
 * the bytes are raw file order — b0 first, high bit marks a packed 3-letter code */
function unpackLanguageOrRegion(b0: number, b1: number, base: number): string {
  if (b0 === 0) return "";
  if ((b0 & 0x80) !== 0) {
    const c0 = base + (b1 & 0x1f);
    const c1 = base + ((b1 & 0xe0) >>> 5) + ((b0 & 0x03) << 3);
    const c2 = base + ((b0 & 0x7c) >>> 2);
    return String.fromCharCode(c0, c1, c2);
  }
  return String.fromCharCode(b0, b1);
}

function hex2(value: number): string {
  return String(value).padStart(2, "0");
}

/** AAPT2-style qualifier string (port of upstream ResConfig.computeQualifiers); "" = default */
function buildQualifiers(v: ConfigValues): string {
  let q = "";
  if (v.mcc !== 0) q += `-mcc${String(v.mcc).padStart(3, "0")}`;
  if (v.mnc !== 0) q += `-mnc${hex2(v.mnc === MNC_ZERO ? 0 : v.mnc)}`;
  if (v.language !== "") {
    if (v.localeScript === "" && (v.region === "" || v.region.length === 2) && v.localeVariant === "") {
      q += `-${v.language}`;
      if (v.region !== "") q += `-r${v.region}`;
    } else {
      q += `-b+${v.language}`;
      if (v.localeScript !== "") q += `+${v.localeScript}`;
      if (v.region !== "") q += `+${v.region}`;
      if (v.localeVariant !== "") q += `+${v.localeVariant}`;
    }
  }
  switch (v.grammaticalInflection & MASK_GRAMMATICAL_GENDER) {
    case 0: break;
    case 1: q += "-neuter"; break;
    case 2: q += "-feminine"; break;
    case 3: q += "-masculine"; break;
    default: q += `-grammaticalGender=${v.grammaticalInflection & MASK_GRAMMATICAL_GENDER}`;
  }
  switch (v.screenLayout & MASK_LAYOUTDIR) {
    case 0: break;
    case 0x40: q += "-ldltr"; break;
    case 0x80: q += "-ldrtl"; break;
    default: q += `-layoutDir=${v.screenLayout & MASK_LAYOUTDIR}`;
  }
  if (v.smallestScreenWidthDp !== 0) q += `-sw${v.smallestScreenWidthDp}dp`;
  if (v.screenWidthDp !== 0) q += `-w${v.screenWidthDp}dp`;
  if (v.screenHeightDp !== 0) q += `-h${v.screenHeightDp}dp`;
  switch (v.screenLayout & MASK_SCREENSIZE) {
    case 0: break;
    case 1: q += "-small"; break;
    case 2: q += "-normal"; break;
    case 3: q += "-large"; break;
    case 4: q += "-xlarge"; break;
    default: q += `-screenSize=${v.screenLayout & MASK_SCREENSIZE}`;
  }
  switch (v.screenLayout & MASK_SCREENLONG) {
    case 0: break;
    case 0x10: q += "-notlong"; break;
    case 0x20: q += "-long"; break;
    default: q += `-screenLong=${v.screenLayout & MASK_SCREENLONG}`;
  }
  switch (v.screenLayout2 & MASK_SCREENROUND) {
    case 0: break;
    case 0x01: q += "-notround"; break;
    case 0x02: q += "-round"; break;
    default: q += `-screenRound=${v.screenLayout2 & MASK_SCREENROUND}`;
  }
  switch (v.colorMode & MASK_COLOR_MODE_WIDECG) {
    case 0: break;
    case 0x01: q += "-nowidecg"; break;
    case 0x02: q += "-widecg"; break;
    default: q += `-colorModeWideCG=${v.colorMode & MASK_COLOR_MODE_WIDECG}`;
  }
  switch (v.colorMode & MASK_COLOR_MODE_HDR) {
    case 0: break;
    case 0x04: q += "-lowdr"; break;
    case 0x08: q += "-highdr"; break;
    default: q += `-colorModeHdr=${v.colorMode & MASK_COLOR_MODE_HDR}`;
  }
  switch (v.orientation) {
    case 0: break;
    case ORIENTATION_PORT: q += "-port"; break;
    case ORIENTATION_LAND: q += "-land"; break;
    case ORIENTATION_SQUARE: q += "-square"; break;
    default: q += `-orientation=${v.orientation}`;
  }
  switch (v.uiMode & MASK_UI_MODE_TYPE) {
    case 0: case 1: break;
    case 2: q += "-desk"; break;
    case 3: q += "-car"; break;
    case 4: q += "-television"; break;
    case 5: q += "-appliance"; break;
    case 6: q += "-watch"; break;
    case 7: q += "-vrheadset"; break;
    case 0x0b: q += "-godzillaui"; break;
    case 0x0c: q += "-smallui"; break;
    case 0x0d: q += "-mediumui"; break;
    case 0x0e: q += "-largeui"; break;
    case 0x0f: q += "-hugeui"; break;
    default: q += `-uiModeType=${v.uiMode & MASK_UI_MODE_TYPE}`;
  }
  switch (v.uiMode & MASK_UI_MODE_NIGHT) {
    case 0: break;
    case 0x10: q += "-notnight"; break;
    case 0x20: q += "-night"; break;
    default: q += `-uiModeNight=${v.uiMode & MASK_UI_MODE_NIGHT}`;
  }
  switch (v.density) {
    case 0: break;
    case DENSITY_LOW: q += "-ldpi"; break;
    case DENSITY_MEDIUM: q += "-mdpi"; break;
    case DENSITY_TV: q += "-tvdpi"; break;
    case DENSITY_HIGH: q += "-hdpi"; break;
    case DENSITY_XHIGH: q += "-xhdpi"; break;
    case DENSITY_XXHIGH: q += "-xxhdpi"; break;
    case DENSITY_XXXHIGH: q += "-xxxhdpi"; break;
    case DENSITY_ANY: q += "-anydpi"; break;
    case DENSITY_NONE: q += "-nodpi"; break;
    default: q += `-${v.density}dpi`;
  }
  switch (v.touchscreen) {
    case 0: break;
    case TOUCHSCREEN_NOTOUCH: q += "-notouch"; break;
    case TOUCHSCREEN_STYLUS: q += "-stylus"; break;
    case TOUCHSCREEN_FINGER: q += "-finger"; break;
    default: q += `-touchscreen=${v.touchscreen}`;
  }
  switch (v.inputFlags & MASK_KEYSHIDDEN) {
    case 0: break;
    case 0x01: q += "-keysexposed"; break;
    case 0x02: q += "-keyshidden"; break;
    case 0x03: q += "-keyssoft"; break;
    default: q += `-keysHidden=${v.inputFlags & MASK_KEYSHIDDEN}`;
  }
  switch (v.keyboard) {
    case 0: break;
    case KEYBOARD_NOKEYS: q += "-nokeys"; break;
    case KEYBOARD_QWERTY: q += "-qwerty"; break;
    case KEYBOARD_12KEY: q += "-12key"; break;
    default: q += `-keyboard=${v.keyboard}`;
  }
  switch (v.inputFlags & MASK_NAVHIDDEN) {
    case 0: break;
    case 0x04: q += "-navexposed"; break;
    case 0x08: q += "-navhidden"; break;
    default: q += `-navHidden=${(v.inputFlags & MASK_NAVHIDDEN) >>> SHIFT_NAVHIDDEN}`;
  }
  switch (v.navigation) {
    case 0: break;
    case NAVIGATION_NONAV: q += "-nonav"; break;
    case NAVIGATION_DPAD: q += "-dpad"; break;
    case NAVIGATION_TRACKBALL: q += "-trackball"; break;
    case NAVIGATION_WHEEL: q += "-wheel"; break;
    default: q += `-navigation=${v.navigation}`;
  }
  if (v.screenWidth !== 0 && v.screenHeight !== 0) q += `-${v.screenWidth}x${v.screenHeight}`;
  if (v.sdkVersion !== 0) {
    q += `-v${v.sdkVersion}`;
    if (v.minorVersion !== 0) q += `.${v.minorVersion}`;
  }
  if (v.unknown) q += "-unk";
  return q.startsWith("-") ? q.slice(1) : q; // AAPT2 style: no leading dash ("" = default)
}

/** COMPLEX dimension/fraction decode (upstream ResPrimitive / AOSP Res_value) */
function formatComplex(type: number, data: number): string {
  const unit = (data >>> 0) & COMPLEX_UNIT_MASK;
  const radix = (data >>> 4) & COMPLEX_RADIX_MASK;
  const mantissa = (data >>> 8) & COMPLEX_MANTISSA_MASK;
  const divisors = [1, 128, 32768, 8388608];
  let value = mantissa / divisors[radix];
  if (type === TYPE_DIMENSION) {
    const units = ["px", "dip", "sp", "pt", "in", "mm"];
    return `${value}${units[unit] ?? "px"}`;
  }
  value *= unit === 1 ? 100 : 0; // COMPLEX_UNIT_FRACTION_PARENT = 1 (‰ handled as %p in aapt)
  const fractions = ["%", "%p"];
  return `${value}${fractions[unit] ?? "%"}`;
}

/**
 * Parse resources.arsc bytes. Best-effort by design: malformed chunks degrade the
 * summary (truncated/notes) instead of failing; the caller decides what to report.
 */
export function parseArsc(buf: Buffer): ArscTable {
  return new Reader(buf).parse();
}

/**
 * Resolve one resource id to a displayable string value, preferring the default
 * config and plain strings. Returns null when the id is unknown or has no usable
 * value (file references and unresolved refs do not count).
 */
export function resolveArscReference(table: ArscTable, resId: number): string | null {
  const resource = table.resources.find((r) => r.id === (resId >>> 0));
  if (!resource) return null;
  const usable = (v: ArscResourceValue): boolean =>
    v.value !== "" && !v.value.startsWith("@file/") && !v.value.startsWith("@ref/");
  const byConfig = (config: string): string | null => {
    const found = resource.values.find((v) => v.config === config && usable(v));
    return found ? found.value : null;
  };
  return byConfig("") ?? byConfig(resource.values[0]?.config ?? "") ?? null;
}
