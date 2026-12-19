#!/usr/bin/env node
/**
 * Cross-platform zero-dependency ZIP packager for DupliPhony's Vite `dist/` bundle.
 * Always writes POSIX `/` entry paths so JUCE `juce::ZipFile` resolves assets
 * identically on macOS, Windows, and Linux.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const distDir = path.resolve(rootDir, process.argv[2] || 'dist');
const outFile = path.resolve(rootDir, process.argv[3] || 'build/web_ui.zip');

if (!fs.existsSync(distDir)) {
  console.error(`[package-web-ui] dist directory not found: ${distDir}`);
  console.error('Run "npm run build" before packaging the WebView bundle.');
  process.exit(1);
}

// Standard IEEE 802.3 CRC-32 table
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, baseDir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      results.push({ full, rel });
    }
  }
  return results;
}

const files = collectFiles(distDir, distDir).sort((a, b) => a.rel.localeCompare(b.rel));
if (files.length === 0) {
  console.error(`[package-web-ui] No files found inside ${distDir}`);
  process.exit(1);
}

const localParts = [];
const centralParts = [];
let offset = 0;

for (const file of files) {
  const raw = fs.readFileSync(file.full);
  const deflated = zlib.deflateRawSync(raw, { level: 9 });
  const useDeflate = deflated.length < raw.length;
  const payload = useDeflate ? deflated : raw;
  const method = useDeflate ? 8 : 0;
  const crc = crc32(raw);
  const nameBuf = Buffer.from(file.rel, 'utf8');

  // Local file header (30 bytes + filename)
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // signature
  localHeader.writeUInt16LE(20, 4); // version needed (2.0)
  localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
  localHeader.writeUInt16LE(method, 8); // compression method
  localHeader.writeUInt16LE(0, 10); // mod time
  localHeader.writeUInt16LE(0, 12); // mod date
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(payload.length, 18);
  localHeader.writeUInt32LE(raw.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28); // extra length

  localParts.push(localHeader, nameBuf, payload);

  // Central directory file header (46 bytes + filename)
  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0); // signature
  centralHeader.writeUInt16LE(20, 4); // version made by
  centralHeader.writeUInt16LE(20, 6); // version needed
  centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
  centralHeader.writeUInt16LE(method, 10);
  centralHeader.writeUInt16LE(0, 12);
  centralHeader.writeUInt16LE(0, 14);
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(payload.length, 20);
  centralHeader.writeUInt32LE(raw.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt16LE(0, 30); // extra length
  centralHeader.writeUInt16LE(0, 32); // comment length
  centralHeader.writeUInt16LE(0, 34); // disk number
  centralHeader.writeUInt16LE(0, 36); // internal attrs
  centralHeader.writeUInt32LE(0, 38); // external attrs
  centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

  centralParts.push(centralHeader, nameBuf);
  offset += localHeader.length + nameBuf.length + payload.length;
}

const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
eocd.writeUInt16LE(0, 4); // disk number
eocd.writeUInt16LE(0, 6); // disk with central dir
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralSize, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20); // comment length

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const zipBuffer = Buffer.concat([...localParts, ...centralParts, eocd]);
fs.writeFileSync(outFile, zipBuffer);

console.log(
  `[package-web-ui] Packed ${files.length} files (${(zipBuffer.length / 1024).toFixed(1)} KB) -> ${outFile}`
);
