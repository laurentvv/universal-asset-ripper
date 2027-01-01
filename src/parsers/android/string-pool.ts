/**
 * Tolerant reader for Android binary string pools (RES_STRING_POOL_TYPE, 0x0001).
 *
 * Logic ported from iBotPeaches/Apktool (Apache-2.0), ResStringPool: UTF-8/UTF-16
 * length prefixes, string offsets at or past the strings block truncated early
 * (upstream #3236), styles block trusted only when styleCount says so, CESU-8
 * fallback for astral chars. Shared by the AXML and ARSC parsers.
 *
 * Never throws on malformed content: degradations land in the returned notes.
 */

const UTF8_FLAG = 0x00000100;

export interface StringPool {
  /** Decoded strings; null = malformed entry dropped */
  strings: Array<string | null>;
  /** Human-readable degradations (empty when the pool parsed cleanly) */
  notes: string[];
  truncated: boolean;
  malformedCount: number;
}

/**
 * Parse a string pool chunk at `pos`. All offsets are relative to the chunk start;
 * the caller has already validated `pos + chunkSize` against the buffer bounds.
 */
export function readStringPool(
  buf: Buffer,
  pos: number,
  chunkSize: number,
  headerSize: number
): StringPool {
  const notes: string[] = [];
  const fail = (message: string, truncated = true): StringPool => ({
    strings: [],
    notes: [message],
    truncated,
    malformedCount: 0
  });

  if (headerSize < 28) return fail(`string pool header too small (${headerSize} bytes)`);
  if (pos + 28 > buf.length) return fail("string pool header extends past end of file");
  const stringCount = buf.readUInt32LE(pos + 8);
  const styleCount = buf.readUInt32LE(pos + 12);
  const flags = buf.readUInt32LE(pos + 16);
  const stringsOffset = buf.readUInt32LE(pos + 20);
  const stylesOffset = buf.readUInt32LE(pos + 24);
  const isUtf8 = (flags & UTF8_FLAG) !== 0;
  const headerEnd = pos + headerSize;

  // Strings block: ends at the styles when real styles exist (upstream #3236:
  // some apps carry a styles offset with zero styles — trust styleCount, not the offset)
  const blockStart = pos + stringsOffset;
  const blockEnd = styleCount > 0 && stylesOffset > stringsOffset ? pos + stylesOffset : pos + chunkSize;
  if (blockStart > buf.length || blockEnd > buf.length) {
    return fail("string pool data extends past end of file");
  }

  // Offsets table sits between the header and the strings block; entries at or past
  // the strings start are lies — stop early (upstream readIntArraySafe)
  const offsets: number[] = [];
  for (let i = 0; i < stringCount; i++) {
    const at = headerEnd + i * 4;
    if (at + 4 > blockStart || at + 4 > buf.length) {
      notes.push(`string offsets truncated after ${offsets.length} of ${stringCount} entries`);
      break;
    }
    offsets.push(buf.readUInt32LE(at));
  }

  const block = buf.subarray(blockStart, blockEnd);
  let malformed = 0;
  const strings: Array<string | null> = [];
  for (const offset of offsets) {
    const decoded = isUtf8 ? decodeUtf8String(block, offset) : decodeUtf16String(block, offset);
    if (decoded === null) malformed++;
    strings.push(decoded);
  }
  if (malformed > 0) notes.push(`${malformed} malformed string(s) dropped from the pool`);
  return { strings, notes, truncated: false, malformedCount: malformed };
}

/** UTF-8 pool entry: two length prefixes (UTF-16 length skipped, UTF-8 length used) */
function decodeUtf8String(block: Buffer, offset: number): string | null {
  if (offset < 0 || offset >= block.length) return null;
  let p = offset;
  p += (block[p] & 0x80) !== 0 ? 2 : 1;
  if (p >= block.length) return null;
  let length = block[p];
  p += 1;
  if ((length & 0x80) !== 0) {
    if (p >= block.length) return null;
    length = ((length & 0x7f) << 8) | block[p];
    p += 1;
  }
  if (p + length > block.length) return null;
  const raw = block.subarray(p, p + length);
  const decoded = raw.toString("utf8");
  // Android sometimes encodes astral chars as CESU-8 (3-byte surrogate halves):
  // the lenient decode then contains U+FFFD — retry with the CESU-8-aware decoder
  if (decoded.includes("\uFFFD")) {
    const cesu = decodeCesu8(raw);
    if (cesu !== null) return cesu;
  }
  return decoded;
}

/** UTF-16 pool entry: u16 length prefix, extended to u32 when the high bit is set */
function decodeUtf16String(block: Buffer, offset: number): string | null {
  if (offset < 0 || offset + 2 > block.length) return null;
  const first = block[offset] | (block[offset + 1] << 8);
  let dataStart: number;
  let byteLength: number;
  if ((first & 0x8000) !== 0) {
    if (offset + 4 > block.length) return null;
    const units = ((first & 0x7fff) << 16) + (block[offset + 3] << 8) + block[offset + 2];
    byteLength = units * 2;
    dataStart = offset + 4;
  } else {
    byteLength = first * 2;
    dataStart = offset + 2;
  }
  if (dataStart + byteLength > block.length) return null;
  return block.toString("utf16le", dataStart, dataStart + byteLength);
}

/**
 * CESU-8 decoder fallback: UTF-8 with 3-byte surrogate halves instead of 4-byte
 * sequences. Returns null when the bytes are not decodable as CESU-8 at all.
 */
function decodeCesu8(raw: Buffer): string | null {
  const units: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const b0 = raw[i];
    if (b0 < 0x80) {
      units.push(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < raw.length) {
      units.push(((b0 & 0x1f) << 6) | (raw[i + 1] & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < raw.length) {
      units.push(((b0 & 0x0f) << 12) | ((raw[i + 1] & 0x3f) << 6) | (raw[i + 2] & 0x3f));
      i += 3;
    } else {
      return null; // 4-byte UTF-8 or invalid lead byte: not CESU-8
    }
  }
  // Combine surrogate pairs produced by CESU-8 into astral code points
  let out = "";
  for (let k = 0; k < units.length; k++) {
    const u = units[k];
    if (u >= 0xd800 && u <= 0xdbff && k + 1 < units.length && units[k + 1] >= 0xdc00 && units[k + 1] <= 0xdfff) {
      out += String.fromCharCode(u, units[k + 1]);
      k += 1;
    } else if (u >= 0xd800 && u <= 0xdfff) {
      return null; // lone surrogate: bytes were not valid CESU-8 after all
    } else {
      out += String.fromCharCode(u);
    }
  }
  return out;
}
