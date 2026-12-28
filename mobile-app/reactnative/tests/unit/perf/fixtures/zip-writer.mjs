/**
 * A real ZIP container writer for the artifact specs — shared by `apkInventory.spec.ts` and
 * `checkBudgetsCli.spec.ts` because the whole point of the fixture is that `unzip` would accept it.
 *
 * This is test-only code, and it is deliberately not in `scripts/`: a writer that lives next to the
 * reader invites the reader to grow a dependency on its assumptions.
 *
 * The traps it can produce are the ones that make hand-rolled ZIP readers lie:
 *  - `deflate: true` → the entry is stored compressed, so the raw and container sizes differ.
 *  - `dataDescriptor: true` → the local header states 0 bytes for CRC and both sizes; only the
 *    central directory tells the truth. A reader that scans local headers reports an empty
 *    native-lib census, which is indistinguishable from "this build has no native libraries".
 *  - more than 0xFFFF entries → a writer without ZIP64 saturates the 16-bit count with the
 *    sentinel, which a reader must treat as "unknown", not as a count.
 */
import zlib from 'node:zlib';

/** @param {Uint8Array} bytes */
export function crc32(bytes) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {Uint8Array} data
 * @property {boolean} [deflate] store the entry deflated instead of raw
 * @property {boolean} [dataDescriptor] put sizes in a trailing descriptor, zero in the local header
 * @property {Uint8Array} [cdExtra]     central-directory "extra field" to write after the name
 */

/** @param {ZipEntry[]} entries @returns {Buffer} */
export function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const deflated = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const method = e.deflate ? 8 : 0;
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.dataDescriptor ? 0x08 : 0, 6);
    local.writeUInt16LE(method, 8);
    // With a data descriptor the local header is not allowed to state sizes or CRC.
    local.writeUInt32LE(e.dataDescriptor ? 0 : crc, 14);
    local.writeUInt32LE(e.dataDescriptor ? 0 : deflated.length, 18);
    local.writeUInt32LE(e.dataDescriptor ? 0 : e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name);
    if (e.dataDescriptor) {
      chunks.push(Buffer.from(deflated));
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(crc, 4);
      d.writeUInt32LE(deflated.length, 8);
      d.writeUInt32LE(e.data.length, 12);
      chunks.push(d);
    } else {
      chunks.push(Buffer.from(deflated));
    }
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(e.dataDescriptor ? 0x08 : 0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(deflated.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    // Info-ZIP and some gradle paths write a TLV extra field (extended timestamp, NTFS, alignment)
    // between the name and the next record. The shipped APKs carry none, so a fixture is the only
    // thing that proves the reader steps over it instead of reading the padding as the next header.
    const cdExtra = e.cdExtra ? Buffer.from(e.cdExtra) : Buffer.alloc(0);
    cd.writeUInt16LE(cdExtra.length, 30);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name, cdExtra);
    offset += local.length + name.length + deflated.length + (e.dataDescriptor ? 16 : 0);
  }
  // The central directory starts where the member data stops, so the offset is the chunk total, not
  // the whole body. A writer that stamps `body.length` here produces a container `unzip` rejects —
  // which is the only reason this line is worth a comment.
  const cd = Buffer.concat(central);
  const body = Buffer.concat([...chunks, cd]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  // The 16-bit fields saturate at 0xFFFF; a writer that cannot emit ZIP64 stamps the sentinel, so
  // a reader must treat that value as "I do not know how many entries there are", not as a count.
  const count = entries.length >= 0xffff ? 0xffff : entries.length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(body.length - cd.length, 16);
  return Buffer.concat([body, eocd]);
}

/** @param {string} s @returns {Buffer} */
export const bytes = (s) => Buffer.from(s, 'utf8');
