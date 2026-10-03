#!/usr/bin/env node
/**
 * Regenerates the tiny SYNTHETIC archive fixtures of archive-extract.test.ts (committed; nothing here is a real
 * submission). RAR cannot be written by libarchive, so the .rar files are built by hand in the RAR 4 format with the
 * "store" method; the .7z files come from `bsdtar --format 7zip`.
 *
 *   node src/lib/files/fixtures/make-archives.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One RAR 4 block: HEAD_CRC is the low 16 bits of the CRC32 of everything after it. */
function block(type, flags, body) {
  const head = Buffer.alloc(5);
  head.writeUInt8(type, 0);
  head.writeUInt16LE(flags, 1);
  head.writeUInt16LE(7 + body.length, 3);
  const rest = Buffer.concat([head, body]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16LE(crc32(rest) & 0xffff, 0);
  return Buffer.concat([crc, rest]);
}

const DOS_TIME = ((2026 - 1980) << 25) | (10 << 21) | (3 << 16) | (12 << 11);
const FHD_PASSWORD = 0x04;
const FHD_DIRECTORY = 0xe0;
const LONG_BLOCK = 0x8000;

/** A stored (uncompressed) file entry; `mode` is the Unix st_mode (a symlink stores its target as the data). */
function fileBlock({ name, data = Buffer.alloc(0), mode = 0o100644, flags = 0, unpSize = data.length, packSize = data.length }) {
  const nameBuf = Buffer.from(name, "utf8");
  const body = Buffer.alloc(25);
  body.writeUInt32LE(packSize, 0); // PACK_SIZE
  body.writeUInt32LE(unpSize, 4); // UNP_SIZE
  body.writeUInt8(3, 8); // HOST_OS: Unix
  body.writeUInt32LE(crc32(data), 9); // FILE_CRC
  body.writeUInt32LE(DOS_TIME, 13);
  body.writeUInt8(20, 17); // UNP_VER 2.0
  body.writeUInt8(0x30, 18); // METHOD: store
  body.writeUInt16LE(nameBuf.length, 19);
  body.writeUInt32LE(mode >>> 0, 21);
  return Buffer.concat([block(0x74, LONG_BLOCK | flags, Buffer.concat([body, nameBuf])), data]);
}

function rar(entries, { end: withEnd = true } = {}) {
  const marker = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
  const main = block(0x73, 0, Buffer.alloc(6));
  const end = block(0x7b, 0x4000, Buffer.alloc(0));
  return Buffer.concat([marker, main, ...entries.map(fileBlock), ...(withEnd ? [end] : [])]);
}

// ── RAR 5 (vints, CRC32 over header size + header): only what a hard link needs
function vint(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}
function block5(type, fields, { extra = Buffer.alloc(0), dataSize } = {}) {
  const hasData = dataSize !== undefined;
  const flags = (extra.length ? 0x01 : 0) | (hasData ? 0x02 : 0);
  const header = Buffer.concat([vint(type), vint(flags), ...(extra.length ? [vint(extra.length)] : []), ...(hasData ? [vint(dataSize)] : []), fields, extra]);
  const sized = Buffer.concat([vint(header.length), header]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32LE(crc32(sized), 0);
  return Buffer.concat([crc, sized]);
}
function file5({ name, data = Buffer.alloc(0), hardlinkTo }) {
  const nameBuf = Buffer.from(name, "utf8");
  const crc = Buffer.alloc(4);
  crc.writeUInt32LE(crc32(data), 0);
  // file flags 0x4 (CRC32 present), unpacked size, attributes (Unix mode), CRC, compression 0 (store), host OS 1 (Unix)
  const fields = Buffer.concat([vint(0x04), vint(data.length), vint(0o100644), crc, vint(0), vint(1), vint(nameBuf.length), nameBuf]);
  let extra = Buffer.alloc(0);
  if (hardlinkTo) {
    const target = Buffer.from(hardlinkTo, "utf8");
    const rec = Buffer.concat([vint(0x05), vint(0x04), vint(0), vint(target.length), target]); // redirection: hard link
    extra = Buffer.concat([vint(rec.length), rec]);
  }
  return Buffer.concat([block5(0x02, fields, { extra, dataSize: data.length }), data]);
}
function rar5(entries) {
  const sig = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
  return Buffer.concat([sig, block5(0x01, vint(0)), ...entries.map(file5), block5(0x05, vint(0))]);
}

const py = (s) => Buffer.from(`${s}\n`, "utf8");

const RARS = {
  "ok.rar": [
    { name: "ias0220_900001", mode: 0o40755, flags: FHD_DIRECTORY },
    { name: "ias0220_900001/package.xml", data: py("<package><name>ias0220_900001</name></package>") },
    { name: "ias0220_900001/ias0220_900001/walker.py", data: py("print('synthetic walker')") },
  ],
  "slip.rar": [{ name: "../escape.py", data: py("print('outside')") }],
  "symlink.rar": [
    { name: "pkg/a.py", data: py("print(1)") },
    { name: "pkg/link", data: Buffer.from("/etc/passwd"), mode: 0o120777 },
  ],
  "encrypted.rar": [{ name: "pkg/secret.py", data: py("print('locked')"), flags: FHD_PASSWORD }],
  // a tiny file whose listing claims 300 MB: refused from the listing alone
  "bomb.rar": [{ name: "pkg/huge.bin", data: Buffer.alloc(16), unpSize: 300 * 1024 * 1024, packSize: 16 }],
};

for (const [name, entries] of Object.entries(RARS)) writeFileSync(path.join(HERE, name), rar(entries));
// cut off mid-entry, with an entry merely NAMED like a password: unreadable, never "password-protected"
writeFileSync(path.join(HERE, "truncated.rar"), rar([{ name: "pkg/password.py", data: py("print('x')"), packSize: 4096, unpSize: 4096 }], { end: false }));
writeFileSync(
  path.join(HERE, "hardlink.rar"),
  rar5([{ name: "pkg/a.py", data: py("print(1)") }, { name: "pkg/h.py", hardlinkTo: "pkg/a.py" }]),
);

const work = mkdtempSync(path.join(tmpdir(), "rg-fixtures-"));
try {
  mkdirSync(path.join(work, "pkg_900002", "pkg_900002"), { recursive: true });
  writeFileSync(path.join(work, "pkg_900002", "setup.py"), py("from setuptools import setup"));
  writeFileSync(path.join(work, "pkg_900002", "pkg_900002", "node.py"), py("print('synthetic node')"));
  execFileSync("bsdtar", ["--format", "7zip", "-cf", path.join(HERE, "ok.7z"), "pkg_900002"], { cwd: work });
  mkdirSync(path.join(work, "sõlm"), { recursive: true });
  writeFileSync(path.join(work, "sõlm", "jälg_ü.py"), py("print('synthetic õ')"));
  execFileSync("bsdtar", ["--format", "7zip", "-cf", path.join(HERE, "unicode.7z"), "sõlm"], { cwd: work });
  symlinkSync("setup.py", path.join(work, "pkg_900002", "link.py"));
  execFileSync("bsdtar", ["--format", "7zip", "-cf", path.join(HERE, "symlink.7z"), "pkg_900002"], { cwd: work });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log("fixtures written to", HERE);
