// Minimal resources.arsc builder for test fixtures. Produces a structurally valid
// RES_TABLE: global value string pool, one package (type + key string pools,
// type specs, type chunks). Supports normal/offset16/sparse entry encodings and
// per-config type chunks (density, locale, sdk version qualifiers).

export const TYPE_STRING = 0x03;
export const TYPE_REFERENCE = 0x01;
export const TYPE_INT_DEC = 0x10;
export const TYPE_INT_HEX = 0x11;
export const TYPE_INT_BOOLEAN = 0x12;

export type EntryEncoding = "normal" | "offset16" | "sparse";

export interface ArscConfigSpec {
  density?: number;
  language?: string;
  region?: string;
  sdkVersion?: number;
  orientation?: number;
}

export interface ArscResourceSpec {
  type: string;
  name: string;
  /** Res_value type */
  valueType: number;
  /** Value payload: string text (TYPE_STRING) or formatted decimal (typed ints) */
  value?: string;
  /** Raw data for typed values (references, ints) */
  data?: number;
}

export interface ArscBuildOptions {
  packageId?: number;
  packageName?: string;
  utf8Pool?: boolean;
  encoding?: EntryEncoding;
  /** One type chunk per config for every type group (default: single default config) */
  configs?: ArscConfigSpec[];
}

class StringTable {
  readonly strings: string[] = [];
  private readonly index = new Map<string, number>();

  add(value: string): number {
    const existing = this.index.get(value);
    if (existing !== undefined) return existing;
    const at = this.strings.length;
    this.strings.push(value);
    this.index.set(value, at);
    return at;
  }
}

function chunkHeader(type: number, headerSize: number, size: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(size, 4);
  return header;
}

function encodeUtf16Entry(s: string): Buffer {
  const units = Buffer.from(s, "utf16le");
  const entry = Buffer.alloc(2 + units.length + 2);
  entry.writeUInt16LE(s.length, 0);
  units.copy(entry, 2);
  entry.writeUInt16LE(0, 2 + units.length);
  return entry;
}

function encodeUtf8Entry(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const entry = Buffer.alloc(2 + bytes.length + 1);
  entry.writeUInt8(s.length, 0);
  entry.writeUInt8(bytes.length, 1);
  bytes.copy(entry, 2);
  entry.writeUInt8(0, 2 + bytes.length);
  return entry;
}

function stringPoolChunk(strings: string[], utf8: boolean): Buffer {
  const entries = strings.map((s) => (utf8 ? encodeUtf8Entry(s) : encodeUtf16Entry(s)));
  const offsets = Buffer.alloc(strings.length * 4);
  const blobs: Buffer[] = [];
  let offset = 0;
  entries.forEach((entry, i) => {
    offsets.writeUInt32LE(offset, i * 4);
    blobs.push(entry);
    offset += entry.length;
  });
  const stringsOffset = 28 + offsets.length;
  const size = (stringsOffset + offset + 3) & ~3;
  const chunk = Buffer.alloc(size);
  chunkHeader(0x0001, 28, size).copy(chunk, 0);
  chunk.writeUInt32LE(strings.length, 8);
  chunk.writeUInt32LE(utf8 ? 0x00000100 : 0, 16);
  chunk.writeUInt32LE(stringsOffset, 20);
  offsets.copy(chunk, 28);
  let at = 28 + offsets.length;
  for (const blob of blobs) {
    blob.copy(chunk, at);
    at += blob.length;
  }
  return chunk;
}

/** ResTable_config (28 bytes: through minorVersion) with the fields the spec fills */
function buildConfig(spec: ArscConfigSpec): Buffer {
  const size = 28;
  const config = Buffer.alloc(size);
  config.writeUInt32LE(size, 0);
  if (spec.language || spec.region) {
    const lang = Buffer.from(spec.language ?? "", "ascii");
    const region = Buffer.from(spec.region ?? "", "ascii");
    if (lang.length === 2) {
      config.writeUInt8(lang[0], 8);
      config.writeUInt8(lang[1], 9);
    }
    if (region.length === 2) {
      config.writeUInt8(region[0], 10);
      config.writeUInt8(region[1], 11);
    }
  }
  if (spec.orientation !== undefined) config.writeUInt8(spec.orientation, 12);
  if (spec.density !== undefined) config.writeUInt16LE(spec.density, 14);
  if (spec.sdkVersion !== undefined) config.writeUInt16LE(spec.sdkVersion, 24);
  return config;
}

function entryRecord(keyIndex: number, valueType: number, data: number): Buffer {
  const entry = Buffer.alloc(16);
  entry.writeUInt16LE(8, 0); // ResTable_entry size
  entry.writeUInt16LE(0, 2); // flags: not complex, not compact
  entry.writeInt32LE(keyIndex, 4);
  entry.writeUInt16LE(8, 8); // Res_value size
  entry.writeUInt8(0, 10); // res0
  entry.writeUInt8(valueType, 11);
  entry.writeUInt32LE(data >>> 0, 12);
  return entry;
}

/**
 * Build a complete resources.arsc. Types get ids in first-appearance order;
 * entries are dense per type chunk. File references are plain TYPE_STRING
 * resources on non-string types (the upstream file-reference convention).
 */
export function buildArsc(specs: ArscResourceSpec[], options: ArscBuildOptions = {}): Buffer {
  const packageId = options.packageId ?? 0x7f;
  const packageName = options.packageName ?? "com.example.res";
  const encoding = options.encoding ?? "normal";
  const configs = options.configs ?? [{}];
  const table = new StringTable();

  // Group resources by type, keeping first-appearance type order
  const typeOrder: string[] = [];
  const byType = new Map<string, ArscResourceSpec[]>();
  for (const spec of specs) {
    if (!byType.has(spec.type)) {
      byType.set(spec.type, []);
      typeOrder.push(spec.type);
    }
    byType.get(spec.type)!.push(spec);
  }

  // Value pool: every string value / file path referenced
  const valueIndex = new Map<string, number>();
  for (const spec of specs) {
    if (spec.valueType === TYPE_STRING && spec.value !== undefined && !valueIndex.has(spec.value)) {
      valueIndex.set(spec.value, table.add(spec.value));
    }
  }

  const typeNames = [...typeOrder];
  for (const name of typeNames) table.add(name);
  const keyNames = [...new Set(specs.map((s) => s.name))];
  for (const name of keyNames) table.add(name);

  const valuePool = stringPoolChunk(table.strings, options.utf8Pool === true);
  const typeId = new Map(typeOrder.map((name, i) => [name, i + 1] as const));

  const packageBody: Buffer[] = [];
  const typePool = stringPoolChunk(typeNames, options.utf8Pool === true);
  const keyPool = stringPoolChunk(keyNames, options.utf8Pool === true);
  const typePoolOffset = 284; // right after the ResTable_package struct
  const keyPoolOffset = typePoolOffset + typePool.length;
  packageBody.push(typePool, keyPool);

  const keyIndexOf = (name: string): number => keyNames.indexOf(name);

  for (const typeName of typeNames) {
    const group = byType.get(typeName)!;
    // Type spec for the type id
    const specChunk = Buffer.alloc(20);
    chunkHeader(0x0202, 20, 20).copy(specChunk, 0);
    specChunk.writeUInt8(typeId.get(typeName)!, 8);
    specChunk.writeUInt32LE(group.length, 12);
    packageBody.push(specChunk);

    // One type chunk per config
    for (const configSpec of configs) {
      const config = buildConfig(configSpec);
      const offsetsSize =
        encoding === "sparse" ? group.length * 4 : encoding === "offset16" ? group.length * 2 : group.length * 4;
      const entriesStart = 20 + config.length + offsetsSize;
      const entries = group.map((spec) =>
        entryRecord(
          keyIndexOf(spec.name),
          spec.valueType,
          spec.valueType === TYPE_STRING ? valueIndex.get(spec.value!)! : (spec.data ?? 0)
        )
      );
      const offsets = Buffer.alloc(offsetsSize);
      entries.forEach((entry, i) => {
        const at = entriesStart + i * entry.length;
        const relativeOffset = at - entriesStart; // entries are 16 bytes: naturally 4-aligned
        if (encoding === "sparse") {
          offsets.writeUInt16LE(i, i * 4);
          offsets.writeUInt16LE(relativeOffset / 4, i * 4 + 2);
        } else if (encoding === "offset16") {
          offsets.writeUInt16LE(relativeOffset / 4, i * 2);
        } else {
          offsets.writeUInt32LE(relativeOffset, i * 4);
        }
      });
      const size = entriesStart + entries.reduce((n, e) => n + e.length, 0);
      const chunk = Buffer.alloc(size);
      chunkHeader(0x0201, 20 + config.length, size).copy(chunk, 0);
      chunk.writeUInt8(typeId.get(typeName)!, 8);
      // ResTable_type flags: 1 = sparse (idx+offset pairs), 2 = offset16 (u16, *4)
      chunk.writeUInt8(encoding === "sparse" ? 0x01 : encoding === "offset16" ? 0x02 : 0, 9);
      chunk.writeUInt32LE(group.length, 12);
      chunk.writeUInt32LE(entriesStart, 16);
      config.copy(chunk, 20);
      offsets.copy(chunk, 20 + config.length);
      let at = entriesStart;
      for (const entry of entries) {
        entry.copy(chunk, at);
        at += entry.length;
      }
      packageBody.push(chunk);
    }
  }

  const packageBodyBuf = Buffer.concat(packageBody);
  const packageHeader = Buffer.alloc(284);
  chunkHeader(0x0200, 284, 284 + packageBodyBuf.length).copy(packageHeader, 0);
  packageHeader.writeUInt32LE(packageId, 8);
  Buffer.from(packageName, "utf16le").copy(packageHeader, 12);
  packageHeader.writeUInt32LE(typePoolOffset, 268); // typeStrings
  packageHeader.writeUInt32LE(typeNames.length, 272); // lastPublicType
  packageHeader.writeUInt32LE(keyPoolOffset, 276); // keyStrings
  packageHeader.writeUInt32LE(keyNames.length, 280); // lastPublicKey

  const body = Buffer.concat([packageHeader, packageBodyBuf]);
  const tableHeader = Buffer.alloc(12);
  chunkHeader(0x0002, 12, 12 + valuePool.length + body.length).copy(tableHeader, 0);
  tableHeader.writeUInt32LE(1, 8); // packageCount

  return Buffer.concat([tableHeader, valuePool, body]);
}
