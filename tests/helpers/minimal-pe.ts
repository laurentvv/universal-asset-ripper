/** Smallest PE32+ image the parser accepts (no sections, no resources) */
export function minimalPe(): Buffer {
  const buf = Buffer.alloc(1024);
  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeInt32LE(128, 0x3c);
  buf.writeUInt32LE(0x00004550, 128);
  buf.writeUInt16LE(0x8664, 128 + 4);
  buf.writeUInt16LE(240, 128 + 20);
  buf.writeUInt16LE(0x020b, 128 + 24);
  return buf;
}

/**
 * Same minimal PE32+ image with a non-zero CLR header data directory (index 14),
 * so the parser reports framework ".NET".
 */
export function minimalDotNetPe(): Buffer {
  const buf = minimalPe();
  const optionalHeader = 128 + 24;
  const dataDirs = optionalHeader + 112; // PE32+ data directories
  buf.writeUInt32LE(16, dataDirs - 4); // NumberOfRvaAndSizes
  buf.writeUInt32LE(0x1000, dataDirs + 14 * 8); // CLR header RVA (non-zero = managed)
  buf.writeUInt32LE(0x48, dataDirs + 14 * 8 + 4); // CLR header size
  return buf;
}
