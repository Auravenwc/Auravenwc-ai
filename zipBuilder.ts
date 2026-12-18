import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const ALLOWED_ROOT_FILES = new Set([
  '.env.example',
  '.gitignore',
  'eslint.config.js',
  'firebase-applet-config.json',
  'firebase-blueprint.json',
  'firestore.rules',
  'index.html',
  'metadata.json',
  'netlify.toml',
  'package.json',
  'server.ts',
  'tsconfig.json',
  'vercel.json',
  'vite.config.ts',
]);

const ALLOWED_DIRS = ['src', 'lib', 'netlify', 'api'];

function collectFiles(rootDir: string): Array<{ relPath: string; data: Buffer }> {
  const normalizedRoot = path.resolve(rootDir);
  const results: Array<{ relPath: string; data: Buffer }> = [];

  for (const fileName of ALLOWED_ROOT_FILES) {
    const fullPath = path.resolve(normalizedRoot, fileName);
    if (!fullPath.startsWith(normalizedRoot + path.sep)) continue;
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      results.push({ relPath: fileName, data: fs.readFileSync(fullPath) });
    }
  }

  function walkDir(dirRel: string) {
    const dirAbs = path.resolve(normalizedRoot, dirRel);
    if (!dirAbs.startsWith(normalizedRoot + path.sep)) return;
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) return;

    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const childRel = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
      const childAbs = path.resolve(normalizedRoot, childRel);
      if (!childAbs.startsWith(normalizedRoot + path.sep)) continue;

      if (entry.isDirectory()) {
        walkDir(childRel);
      } else if (entry.isFile()) {
        results.push({ relPath: childRel, data: fs.readFileSync(childAbs) });
      }
    }
  }

  for (const dirName of ALLOWED_DIRS) {
    walkDir(dirName);
  }

  return results;
}

export function buildProjectZipBuffer(rootDir: string): Buffer {
  const files = collectFiles(rootDir);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPath, 'utf8');
    const crc = zlib.crc32(file.data) >>> 0;
    const compressed = zlib.deflateRawSync(file.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(file.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(file.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(files.length, 8);
  endRecord.writeUInt16LE(files.length, 10);
  endRecord.writeUInt32LE(centralSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endRecord]);
}
