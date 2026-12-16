// Is this file an image from its first byte to its last? Sending "images only" would mean little if four bytes at the
// front were enough. It is a check of the structure: someone who builds a valid image around a text still gets it through.
import { crc32 } from "node:zlib";

export function isWholeImage(data: Buffer): boolean {
  return isPng(data) || isJpeg(data) || isGif(data) || isWebp(data);
}

/** Every chunk has its right checksum, from IHDR to IEND, and nothing follows. */
function isPng(d: Buffer): boolean {
  if (d.length < 57 || d.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n" || d.toString("latin1", 12, 16) !== "IHDR") return false;
  for (let at = 8; at + 12 <= d.length; ) {
    const size = d.readUInt32BE(at), end = at + 12 + size;
    if (end > d.length || crc32(d.subarray(at + 4, end - 4)) !== d.readUInt32BE(end - 4)) return false;
    if (d.toString("latin1", at + 4, at + 8) === "IEND") return end === d.length;
    at = end;
  }
  return false;
}

/**
 * Well-formed segments from start to end marker, with a frame header and picture data in between. After the end only zero
 * padding or further whole JPEGs (phones append a second picture) may follow.
 */
function isJpeg(d: Buffer): boolean {
  if (d.length < 20 || d[0] !== 0xff || d[1] !== 0xd8) return false;
  let frame = false, scan = false;
  for (let at = 2; at + 2 <= d.length; ) {
    if (d[at] !== 0xff) return false;
    const marker = d[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xd9) {
      let next = at + 2;
      while (next < d.length && d[next] === 0) next++;
      return frame && scan && (next === d.length || isJpeg(d.subarray(next)));
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) frame = true;
    if (at + 4 > d.length) return false;
    const size = d.readUInt16BE(at + 2);
    if (size < 2) return false;
    at += 2 + size;
    if (marker !== 0xda) continue;
    scan = true;
    // Picture data runs to the next marker; ff00 is a data byte, d0 to d7 are restart points inside it.
    while (at + 1 < d.length && !(d[at] === 0xff && d[at + 1] !== 0 && !(d[at + 1] >= 0xd0 && d[at + 1] <= 0xd7))) at++;
  }
  return false;
}

/** Header, blocks that add up, and the trailer as the last byte. */
function isGif(d: Buffer): boolean {
  if (d.length < 14 || !/^GIF8[79]a$/.test(d.toString("latin1", 0, 6))) return false;
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let at = 13 + table(d[10]), pictures = 0;
  while (at < d.length) {
    if (d[at] === 0x3b) return pictures > 0 && at === d.length - 1;
    if (d[at] === 0x21) at += 2;
    else if (d[at] === 0x2c) {
      pictures++;
      at += 11 + table(d[at + 9] ?? 0);
    } else return false;
    while (d[at]) at += 1 + d[at];
    at++;
  }
  return false;
}

/** The size in the header is the size of the file, and the chunks fill it. */
function isWebp(d: Buffer): boolean {
  if (d.length < 20 || d.toString("latin1", 0, 4) !== "RIFF" || d.toString("latin1", 8, 12) !== "WEBP" || d.readUInt32LE(4) + 8 !== d.length) return false;
  let at = 12, picture = false;
  while (at + 8 <= d.length) {
    if (/^(VP8[ L]|ANMF)$/.test(d.toString("latin1", at, at + 4))) picture = true;
    const size = d.readUInt32LE(at + 4);
    at += 8 + size + (size & 1);
  }
  return picture && at === d.length;
}
