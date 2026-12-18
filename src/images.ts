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

/** One whole JPEG, or several in a row (phones append a second picture), with nothing but zero padding in between and after. */
function isJpeg(d: Buffer): boolean {
  for (let at = 0; ; ) {
    const end = jpegEnd(d, at);
    if (end < 0) return false;
    for (at = end; at < d.length && d[at] === 0; ) at++;
    if (at === d.length) return true;
  }
}

/** Where the JPEG that starts at `at` ends, or -1: well-formed segments, a frame header, and scans that hold picture data. */
function jpegEnd(d: Buffer, at: number): number {
  if (d[at] !== 0xff || d[at + 1] !== 0xd8) return -1;
  let frame = false, scan = false;
  for (at += 2; at + 2 <= d.length; ) {
    if (d[at] !== 0xff) return -1;
    const marker = d[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xd9) return frame && scan ? at + 2 : -1;
    if (at + 4 > d.length) return -1;
    const size = d.readUInt16BE(at + 2);
    if (size < 2 || at + 2 + size > d.length) return -1;
    const parts = (offset: number) => d[at + 4 + offset];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 8 || !parts(5) || size !== 8 + 3 * parts(5)) return -1;
      frame = true;
    }
    if (marker === 0xda && (!frame || size < 6 || !parts(0) || size !== 6 + 2 * parts(0))) return -1;
    at += 2 + size;
    if (marker !== 0xda) continue;
    // Picture data runs to the next marker; ff00 is a data byte, d0 to d7 are restart points inside it.
    const from = at;
    while (at + 1 < d.length && !(d[at] === 0xff && d[at + 1] !== 0 && !(d[at + 1] >= 0xd0 && d[at + 1] <= 0xd7))) at++;
    if (at === from) return -1;
    scan = true;
  }
  return -1;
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
