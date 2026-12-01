/**
 * Minimal ZIP writer (stored, no compression: images, videos and PDFs are already
 * compressed). Copied from the theme's assets/download-assets.js so both produce the
 * same archives. Runs in the browser; Node 18+ has Blob too, which the tests use.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * @param {{ path: string, blob: Blob, size: number, crc: number }[]} entries
 * @param {Date} [now]
 */
export function createZip(entries, now = new Date()) {
  const encoder = new TextEncoder();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const UTF8_FLAG = 0x0800;

  const fileParts = [];
  const directoryParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // local file header signature
    local.setUint16(4, 20, true); // version needed to extract
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, 0, true); // method: stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, entry.crc, true);
    local.setUint32(18, entry.size, true); // compressed size
    local.setUint32(22, entry.size, true); // uncompressed size
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true); // extra field length
    fileParts.push(local, name, entry.blob);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true); // central directory header signature
    central.setUint16(4, 20, true); // version made by
    central.setUint16(6, 20, true); // version needed to extract
    central.setUint16(8, UTF8_FLAG, true);
    central.setUint16(10, 0, true); // method: stored
    central.setUint16(12, dosTime, true);
    central.setUint16(14, dosDate, true);
    central.setUint32(16, entry.crc, true);
    central.setUint32(20, entry.size, true);
    central.setUint32(24, entry.size, true);
    central.setUint16(28, name.length, true);
    // 30–41: extra length, comment length, disk number, internal and external attributes (all 0)
    central.setUint32(42, offset, true); // offset of the local header
    directoryParts.push(central, name);

    offset += 30 + name.length + entry.size;
  }

  const directorySize = directoryParts.reduce((total, part) => total + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory signature
  end.setUint16(8, entries.length, true); // entries on this disk
  end.setUint16(10, entries.length, true); // entries in total
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true); // offset of the central directory

  return new Blob([...fileParts, ...directoryParts, end], { type: "application/zip" });
}
