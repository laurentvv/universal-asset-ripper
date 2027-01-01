import type { ApktoolManifestInfo } from "../../utils/apktool.js";
import { readStringPool } from "./string-pool.js";

/**
 * Dependency-free parser for binary Android XML (AXML), sized for AndroidManifest.xml.
 *
 * Logic ported from iBotPeaches/Apktool (Apache-2.0): ResChunkPullParser (chunk walk
 * with header validation) and BinaryXmlResourceParser (attribute walk from the
 * chunk-header end, resource-map android: resolution, attribute records smaller than
 * 20 bytes ignored, extended records skipped). String pools go through the shared
 * tolerant reader (string-pool.ts).
 *
 * Never throws on malformed content: every degradation lands in `truncated` / `notes`,
 * matching the container-reporting honesty contract of this repository.
 */

export interface AxmlManifestInfo extends ApktoolManifestInfo {
  /** The file ended inside a chunk or a chunk claimed more bytes than exist */
  truncated: boolean;
  /** Human-readable degradations (empty when the document parsed cleanly) */
  notes: string[];
  /** android:label of <application> as written (string literal or "@ref/0x…" id) */
  applicationLabel?: string;
}

const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_XML_FIRST_CHUNK_TYPE = 0x0100;
const RES_XML_LAST_CHUNK_TYPE = 0x017f;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;

const RES_XML_TYPE = 0x0003;
const CHUNK_HEADER_SIZE = 8;
const ATTRIBUTE_SIZE = 20;
const ANDROID_NS = "http://schemas.android.com/apk/res/android";
const ANDROID_RES_ID_PREFIX = 0x01010000;

/** Res_value data types (only the ones worth formatting here) */
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;
const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_DYNAMIC_REFERENCE = 0x07;

interface AttributeRef {
  ns: number;
  name: number;
  valueType: number;
  valueData: number;
}

interface ElementAttrs {
  android: Map<string, string>;
  plain: Map<string, string>;
}

class Reader {
  private pool: Array<string | null> = [];
  private resourceIds: number[] = [];
  private anyTruncated = false;
  private readonly notes: string[] = [];

  constructor(private readonly buf: Buffer) {}

  private note(message: string): void {
    this.notes.push(message);
  }

  private markTruncated(message: string): void {
    this.anyTruncated = true;
    this.note(message);
  }

  private parseStringPoolChunk(pos: number, chunkSize: number, headerSize: number): void {
    const pool = readStringPool(this.buf, pos, chunkSize, headerSize);
    this.pool = pool.strings;
    this.notes.push(...pool.notes);
    if (pool.truncated) this.anyTruncated = true;
  }

  private parseResourceMap(pos: number, chunkSize: number, headerSize: number): void {
    const count = Math.floor((chunkSize - headerSize) / 4);
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      const at = pos + headerSize + i * 4;
      if (at + 4 > this.buf.length) {
        this.markTruncated("resource map extends past end of file");
        break;
      }
      ids.push(this.buf.readUInt32LE(at));
    }
    this.resourceIds = ids;
  }

  /** Resolve one attribute: android:-namespaced or plain, name and formatted value */
  private resolveAttribute(attr: AttributeRef): { android: boolean; name: string | null; value: string | null } {
    const name = attr.name >= 0 && attr.name < this.pool.length ? this.pool[attr.name] : null;
    // Primary: the resource map maps attribute name indices to android resource ids
    const resId = attr.name >= 0 && attr.name < this.resourceIds.length ? this.resourceIds[attr.name] : 0;
    const isAndroidByMap = resId !== 0 && (resId & 0xffff0000) === ANDROID_RES_ID_PREFIX;
    // Fallback: the attribute namespace string
    const uri = attr.ns >= 0 && attr.ns < this.pool.length ? this.pool[attr.ns] : null;
    const isAndroid = isAndroidByMap || uri === ANDROID_NS;
    return { android: isAndroid, name, value: this.formatValue(attr) };
  }

  private formatValue(attr: AttributeRef): string | null {
    switch (attr.valueType) {
      case TYPE_STRING:
        return attr.valueData >= 0 && attr.valueData < this.pool.length ? this.pool[attr.valueData] : null;
      case TYPE_INT_DEC:
        return String(attr.valueData >>> 0);
      case TYPE_INT_HEX:
        return `0x${(attr.valueData >>> 0).toString(16)}`;
      case TYPE_INT_BOOLEAN:
        return attr.valueData !== 0 ? "true" : "false";
      case TYPE_REFERENCE:
        return `@ref/0x${(attr.valueData >>> 0).toString(16)}`;
      case TYPE_ATTRIBUTE:
      case TYPE_DYNAMIC_REFERENCE:
        return `@attr/0x${(attr.valueData >>> 0).toString(16)}`;
      default:
        return String(attr.valueData >>> 0);
    }
  }

  /** Read the attributes of a START_ELEMENT chunk; returns android:/plain attr maps */
  private readStartElementAttributes(pos: number, chunkSize: number, headerSize: number): ElementAttrs {
    const android = new Map<string, string>();
    const plain = new Map<string, string>();
    const buf = this.buf;
    // ResXMLTree_attrExt starts at the chunk-header end (headerSize already covers
    // the ResXMLTree_node line+comment); attributeStart is relative to attrExt
    const attrExtStart = pos + headerSize;
    if (attrExtStart + 20 > buf.length) {
      this.markTruncated("start element extends past end of file");
      return { android, plain };
    }
    const attributeStart = buf.readUInt16LE(attrExtStart + 8);
    const attributeSize = buf.readUInt16LE(attrExtStart + 10);
    let attributeCount = buf.readUInt16LE(attrExtStart + 12);
    if (attributeSize < ATTRIBUTE_SIZE) {
      this.note(`attributes ignored: record size ${attributeSize} is smaller than ${ATTRIBUTE_SIZE} bytes`);
      return { android, plain };
    }
    const attrsStart = attrExtStart + attributeStart;
    const chunkEnd = pos + chunkSize;
    if (attrsStart + attributeCount * attributeSize > chunkEnd) {
      attributeCount = Math.max(0, Math.floor((chunkEnd - attrsStart) / attributeSize));
      this.markTruncated("attribute table truncated by chunk boundary");
    }
    for (let i = 0; i < attributeCount; i++) {
      const at = attrsStart + i * attributeSize;
      if (at + ATTRIBUTE_SIZE > buf.length) {
        this.markTruncated("attribute record extends past end of file");
        break;
      }
      const attr: AttributeRef = {
        ns: buf.readInt32LE(at),
        name: buf.readInt32LE(at + 4),
        valueType: buf.readUInt8(at + 15),
        valueData: buf.readInt32LE(at + 16)
      };
      const resolved = this.resolveAttribute(attr);
      if (resolved.name === null || resolved.value === null) continue;
      if (resolved.android) android.set(resolved.name, resolved.value);
      else plain.set(resolved.name, resolved.value);
    }
    return { android, plain };
  }

  /** Walk the document and collect manifest-level info. Never throws on malformed input. */
  collect(): AxmlManifestInfo {
    const buf = this.buf;
    const info: AxmlManifestInfo = {
      package: "",
      versionName: undefined,
      versionCode: undefined,
      minSdk: undefined,
      targetSdk: undefined,
      permissions: [],
      truncated: false,
      notes: []
    };
    if (buf.length < CHUNK_HEADER_SIZE) {
      info.truncated = true;
      info.notes.push(`file too short for an AXML document (${buf.length} bytes)`);
      return info;
    }
    const docType = buf.readUInt16LE(0);
    if (docType !== RES_XML_TYPE) {
      info.notes.push(`not an AXML document (chunk type 0x${docType.toString(16)})`);
      return info;
    }

    let pos = buf.readUInt16LE(2); // document header size, sub-chunks follow
    const docEnd = Math.min(buf.readUInt32LE(4), buf.length);
    if (docEnd < buf.length) info.notes.push("document size shorter than file: trailing bytes ignored");

    // Open element stack: name + depth (end elements only decrement the depth)
    const stack: Array<{ name: string | null; depth: number }> = [];
    let depth = 0;

    while (pos + CHUNK_HEADER_SIZE <= docEnd) {
      const type = buf.readUInt16LE(pos);
      const headerSize = buf.readUInt16LE(pos + 2);
      const size = buf.readUInt32LE(pos + 4);
      if (headerSize < CHUNK_HEADER_SIZE || size < headerSize) {
        info.truncated = true;
        info.notes.push(
          `invalid chunk header at 0x${pos.toString(16)} (type=0x${type.toString(16)}, headerSize=${headerSize}, size=${size})`
        );
        break;
      }
      if (pos + size > docEnd) {
        info.truncated = true;
        info.notes.push(`chunk at 0x${pos.toString(16)} extends past document end (declared ${size} bytes)`);
        break;
      }

      if (type === RES_STRING_POOL_TYPE) {
        this.parseStringPoolChunk(pos, size, headerSize);
      } else if (type === RES_XML_RESOURCE_MAP_TYPE) {
        this.parseResourceMap(pos, size, headerSize);
      } else if (type >= RES_XML_FIRST_CHUNK_TYPE && type <= RES_XML_LAST_CHUNK_TYPE) {
        if (type === RES_XML_START_ELEMENT_TYPE) {
          depth += 1;
          // ResXMLTree_attrExt: ns at +0, element name index at +4
          const nameIdx = buf.readInt32LE(pos + headerSize + 4);
          const elementName = nameIdx >= 0 && nameIdx < this.pool.length ? this.pool[nameIdx] : null;
          stack.push({ name: elementName, depth });
          this.absorbElement(elementName, depth, this.readStartElementAttributes(pos, size, headerSize), info);
        } else if (type === RES_XML_END_ELEMENT_TYPE) {
          depth -= 1;
          while (stack.length > 0 && stack[stack.length - 1].depth > depth) stack.pop();
        }
        // Namespace chunks carry prefix/uri pairs; android: resolution reads the
        // attribute's own namespace index, so nothing to track here
      }
      pos += size;
    }
    if (this.anyTruncated) info.truncated = true;
    info.notes.push(...this.notes);
    return info;
  }

  /** Fold one element's attributes into the manifest info being built */
  private absorbElement(elementName: string | null, depth: number, attrs: ElementAttrs, info: AxmlManifestInfo): void {
    if (depth === 1 && elementName === "manifest") {
      const pkg = attrs.plain.get("package");
      if (pkg !== undefined) info.package = pkg;
      const versionCode = attrs.android.get("versionCode");
      if (versionCode !== undefined) info.versionCode = versionCode;
      const versionName = attrs.android.get("versionName");
      if (versionName !== undefined) info.versionName = versionName;
    } else if (depth === 2 && elementName === "uses-sdk") {
      const minSdk = attrs.android.get("minSdkVersion");
      if (minSdk !== undefined) info.minSdk = minSdk;
      const targetSdk = attrs.android.get("targetSdkVersion");
      if (targetSdk !== undefined) info.targetSdk = targetSdk;
    } else if (depth === 2 && elementName === "application") {
      const label = attrs.android.get("label");
      if (label !== undefined && label !== "") info.applicationLabel = label;
    } else if (depth === 2 && (elementName === "uses-permission" || elementName === "uses-permission-sdk-23")) {
      const name = attrs.android.get("name");
      if (name !== undefined && name !== "") info.permissions.push(name);
    }
  }
}

/**
 * Parse AndroidManifest.xml AXML bytes into the same summary the apktool-decoded
 * path produces, plus honesty fields. Throws only when the argument is not a
 * readable buffer at all; malformed content degrades into notes.
 */
export function parseAxmlManifest(buf: Buffer): AxmlManifestInfo {
  return new Reader(buf).collect();
}
