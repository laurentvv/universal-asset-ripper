// Minimal AXML (binary Android XML) encoder for test fixtures. Produces the standard
// chunk layout aapt writes: document header, string pool (UTF-8 or UTF-16), resource
// map, namespace + start/end element chunks. Complements apk-writer.ts (zip side).

const RES_XML_TYPE = 0x0003;
const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;

const UTF8_FLAG = 0x00000100;

/** Real android:* attribute resource ids (AOSP framework attrs) */
export const ANDROID_ATTR_IDS: Record<string, number> = {
  name: 0x01010003,
  label: 0x01010001,
  versionCode: 0x0101021b,
  versionName: 0x0101021c,
  minSdkVersion: 0x0101020c,
  targetSdkVersion: 0x01010270
};

export const ANDROID_NS_URI = "http://schemas.android.com/apk/res/android";

/** Res_value data types */
export const TYPE_STRING = 0x03;
export const TYPE_INT_DEC = 0x10;
export const TYPE_INT_HEX = 0x11;

export interface ManifestSpec {
  package: string;
  versionCode?: { value: number; type: number };
  versionName?: string;
  minSdk?: string;
  targetSdk?: string;
  permissions?: string[];
  permissionsSdk23?: string[];
  appLabel?: string;
  /** android:label as a resource reference (the common aapt2 layout): the target resId */
  appLabelRef?: number;
}

export interface AxmlBuildOptions {
  /** Encode the string pool as UTF-8 (default: UTF-16, what aapt emits by default) */
  utf8Pool?: boolean;
  /** Emit the android resource-map chunk (default true; false exercises ns-string fallback) */
  resourceMap?: boolean;
  /** Emit the android namespace declaration chunks (default true) */
  namespace?: boolean;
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

function nodeChunk(type: number, body: Buffer): Buffer {
  // ResXMLTree_node: chunk header + line number + comment (-1 = none)
  const size = 16 + body.length;
  const node = Buffer.alloc(16 + body.length);
  chunkHeader(type, 16, size).copy(node, 0);
  node.writeInt32LE(1, 8); // line number
  node.writeInt32LE(-1, 12); // comment
  body.copy(node, 16);
  return node;
}

function encodeUtf16Entry(s: string): Buffer {
  const units = Buffer.from(s, "utf16le");
  const entry = Buffer.alloc(2 + units.length + 2);
  entry.writeUInt16LE(s.length, 0);
  units.copy(entry, 2);
  entry.writeUInt16LE(0, 2 + units.length); // NUL terminator
  return entry;
}

function encodeUtf8Entry(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const entry = Buffer.alloc(2 + bytes.length + 1);
  entry.writeUInt8(s.length, 0); // UTF-16 code units
  entry.writeUInt8(bytes.length, 1); // UTF-8 bytes
  bytes.copy(entry, 2);
  entry.writeUInt8(0, 2 + bytes.length); // NUL terminator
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
  const unpadded = stringsOffset + offset;
  const size = (unpadded + 3) & ~3;
  const chunk = Buffer.alloc(size);
  chunkHeader(RES_STRING_POOL_TYPE, 28, size).copy(chunk, 0);
  chunk.writeUInt32LE(strings.length, 8);
  chunk.writeUInt32LE(0, 12); // styleCount
  chunk.writeUInt32LE(utf8 ? UTF8_FLAG : 0, 16);
  chunk.writeUInt32LE(stringsOffset, 20);
  chunk.writeUInt32LE(0, 24); // stylesOffset
  offsets.copy(chunk, 28);
  let at = 28 + offsets.length;
  for (const blob of blobs) {
    blob.copy(chunk, at);
    at += blob.length;
  }
  return chunk;
}

interface AttrSpec {
  name: string;
  /** undefined = plain attribute (no namespace) */
  android?: boolean;
  value: string;
  valueType?: number;
  /** For non-string typed values: the raw u32 payload */
  data?: number;
}

function attributeRecord(attr: AttrSpec, table: StringTable, androidNsUri: number): Buffer {
  const nameIdx = table.add(attr.name);
  const isString = (attr.valueType ?? TYPE_STRING) === TYPE_STRING;
  const valueIdx = isString ? table.add(attr.value) : -1;
  const nsIdx = attr.android ? androidNsUri : -1;
  const record = Buffer.alloc(20);
  record.writeInt32LE(nsIdx, 0);
  record.writeInt32LE(nameIdx, 4);
  record.writeInt32LE(valueIdx, 8); // rawValue
  record.writeUInt16LE(8, 12); // Res_value size
  record.writeUInt8(0, 14); // res0
  record.writeUInt8(attr.valueType ?? TYPE_STRING, 15);
  record.writeInt32LE(isString ? valueIdx : (attr.data ?? Number(attr.value)), 16);
  return record;
}

function startElement(name: string, attrs: AttrSpec[], table: StringTable, androidNsUri: number): Buffer {
  const nameIdx = table.add(name);
  const records = attrs.map((a) => attributeRecord(a, table, androidNsUri));
  const attrExt = Buffer.alloc(20);
  attrExt.writeInt32LE(-1, 0); // ns of the element itself
  attrExt.writeInt32LE(nameIdx, 4);
  attrExt.writeUInt16LE(20, 8); // attributeStart
  attrExt.writeUInt16LE(20, 10); // attributeSize
  attrExt.writeUInt16LE(attrs.length, 12);
  attrExt.writeUInt16LE(0, 14); // idIndex
  attrExt.writeUInt16LE(0, 16); // classIndex
  attrExt.writeUInt16LE(0, 18); // styleIndex
  return nodeChunk(RES_XML_START_ELEMENT_TYPE, Buffer.concat([attrExt, ...records]));
}

function endElement(name: string, table: StringTable): Buffer {
  const body = Buffer.alloc(8);
  body.writeInt32LE(-1, 0);
  body.writeInt32LE(table.add(name), 4);
  return nodeChunk(RES_XML_END_ELEMENT_TYPE, body);
}

/**
 * Build a binary AndroidManifest.xml for the given spec. Every string that any
 * chunk will reference is pre-registered before the pool chunk is emitted, so
 * indices stay consistent whatever the caller adds.
 */
export function buildAxmlManifest(spec: ManifestSpec, options: AxmlBuildOptions = {}): Buffer {
  const table = new StringTable();
  const androidUriIdx = table.add(ANDROID_NS_URI);
  const androidPrefixIdx = table.add("android");
  // Deterministic pre-registration: element tags, android attr names, then values
  for (const tag of ["manifest", "uses-sdk", "uses-permission", "uses-permission-sdk-23", "application"]) {
    table.add(tag);
  }
  for (const name of Object.keys(ANDROID_ATTR_IDS)) table.add(name);
  // Attribute names outside the android framework set (plain attributes)
  table.add("package");
  table.add(spec.package);
  if (spec.versionName) table.add(spec.versionName);
  for (const p of [...(spec.permissions ?? []), ...(spec.permissionsSdk23 ?? [])]) table.add(p);
  if (spec.appLabel !== undefined) table.add(spec.appLabel);

  const manifestAttrs: AttrSpec[] = [
    { name: "package", value: spec.package },
    ...(spec.versionCode
      ? [
          {
            name: "versionCode",
            android: true,
            value: "",
            valueType: spec.versionCode.type,
            data: spec.versionCode.value
          }
        ]
      : []),
    ...(spec.versionName ? [{ name: "versionName", android: true, value: spec.versionName }] : [])
  ];
  const usesSdkAttrs: AttrSpec[] = [
    ...(spec.minSdk ? [{ name: "minSdkVersion", android: true, value: spec.minSdk, valueType: TYPE_INT_DEC }] : []),
    ...(spec.targetSdk
      ? [{ name: "targetSdkVersion", android: true, value: spec.targetSdk, valueType: TYPE_INT_DEC }]
      : [])
  ];
  const permissionElements = [
    ...(spec.permissions ?? []).map(
      (name): { tag: string; attr: AttrSpec } => ({
        tag: "uses-permission",
        attr: { name: "name", android: true, value: name }
      })
    ),
    ...(spec.permissionsSdk23 ?? []).map(
      (name): { tag: string; attr: AttrSpec } => ({
        tag: "uses-permission-sdk-23",
        attr: { name: "name", android: true, value: name }
      })
    )
  ];

  const body: Buffer[] = [stringPoolChunk(table.strings, options.utf8Pool === true)];

  if (options.resourceMap !== false) {
    // One u32 per string index; android attribute names carry their framework id
    const ids: number[] = [];
    for (const [name, id] of Object.entries(ANDROID_ATTR_IDS)) {
      ids[table.add(name)] = id;
    }
    const filled = Array.from({ length: ids.length }, (_, i) => ids[i] ?? 0);
    const map = Buffer.alloc(filled.length * 4);
    filled.forEach((id, i) => map.writeUInt32LE(id, i * 4));
    body.push(chunkHeader(RES_XML_RESOURCE_MAP_TYPE, 8, 8 + map.length), map);
  }

  if (options.namespace !== false) {
    const nsBody = Buffer.alloc(8);
    nsBody.writeInt32LE(androidPrefixIdx, 0);
    nsBody.writeInt32LE(androidUriIdx, 4);
    body.push(nodeChunk(RES_XML_START_NAMESPACE_TYPE, nsBody));
  }

  body.push(startElement("manifest", manifestAttrs, table, androidUriIdx));
  if (usesSdkAttrs.length > 0) {
    body.push(startElement("uses-sdk", usesSdkAttrs, table, androidUriIdx), endElement("uses-sdk", table));
  }
  for (const { tag, attr } of permissionElements) {
    body.push(startElement(tag, [attr], table, androidUriIdx), endElement(tag, table));
  }
  if (spec.appLabel !== undefined || spec.appLabelRef !== undefined) {
    const label: AttrSpec = spec.appLabelRef
      ? { name: "label", android: true, value: "", valueType: 0x01, data: spec.appLabelRef }
      : { name: "label", android: true, value: spec.appLabel! };
    body.push(startElement("application", [label], table, androidUriIdx), endElement("application", table));
  }
  body.push(endElement("manifest", table));

  if (options.namespace !== false) {
    const nsBody = Buffer.alloc(8);
    nsBody.writeInt32LE(androidPrefixIdx, 0);
    nsBody.writeInt32LE(androidUriIdx, 4);
    body.push(nodeChunk(RES_XML_END_NAMESPACE_TYPE, nsBody));
  }

  const bodyBuf = Buffer.concat(body);
  return Buffer.concat([chunkHeader(RES_XML_TYPE, 8, 8 + bodyBuf.length), bodyBuf]);
}
