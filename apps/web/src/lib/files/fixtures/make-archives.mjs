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
function fileBlock({ name, data = Buffer.alloc(0), mode = 0o100644, flags = 0 }) {
  const nameBuf = Buffer.from(name, "utf8");
  const body = Buffer.alloc(25);
  body.writeUInt32LE(data.length, 0); // PACK_SIZE
  body.writeUInt32LE(data.length, 4); // UNP_SIZE
  body.writeUInt8(3, 8); // HOST_OS: Unix
  body.writeUInt32LE(crc32(data), 9); // FILE_CRC
  body.writeUInt32LE(DOS_TIME, 13);
  body.writeUInt8(20, 17); // UNP_VER 2.0
  body.writeUInt8(0x30, 18); // METHOD: store
  body.writeUInt16LE(nameBuf.length, 19);
  body.writeUInt32LE(mode >>> 0, 21);
  return Buffer.concat([block(0x74, LONG_BLOCK | flags, Buffer.concat([body, nameBuf])), data]);
}

function rar(entries) {
  const marker = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
  const main = block(0x73, 0, Buffer.alloc(6));
  const end = block(0x7b, 0x4000, Buffer.alloc(0));
  return Buffer.concat([marker, main, ...entries.map(fileBlock), end]);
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
};

for (const [name, entries] of Object.entries(RARS)) writeFileSync(path.join(HERE, name), rar(entries));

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
