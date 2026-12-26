'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { MAX_WAS_METADATA_BYTES, modifyWasMetadata } = require('../plugins/namesticker');

const SIG = { local: 0x04034b50, central: 0x02014b50, descriptor: 0x08074b50, end: 0x06054b50 };
function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(withSignature) {
  const filename = Buffer.from('sticker/overridden_metadata.json');
  const raw = Buffer.from(JSON.stringify({ 'sticker-pack-name': 'old', 'sticker-pack-publisher': 'old' }));
  const crc = crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(SIG.local, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0008, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(filename.length, 26);
  const descriptor = Buffer.alloc(withSignature ? 16 : 12);
  const offset = withSignature ? 4 : 0;
  if (withSignature) descriptor.writeUInt32LE(SIG.descriptor, 0);
  descriptor.writeUInt32LE(crc, offset);
  descriptor.writeUInt32LE(raw.length, offset + 4);
  descriptor.writeUInt32LE(raw.length, offset + 8);
  const localBlock = Buffer.concat([local, filename, raw, descriptor]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(SIG.central, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0008, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(raw.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt32LE(0, 42);
  const cd = Buffer.concat([central, filename]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG.end, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(localBlock.length, 16);
  return Buffer.concat([localBlock, cd, eocd]);
}

function makeDeflatedZip(raw, declaredUncompressedSize = raw.length) {
  const filename = Buffer.from('sticker/overridden_metadata.json');
  const compressed = zlib.deflateRawSync(raw);
  const crc = crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(SIG.local, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(declaredUncompressedSize, 22);
  local.writeUInt16LE(filename.length, 26);
  const localBlock = Buffer.concat([local, filename, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(SIG.central, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(declaredUncompressedSize, 24);
  central.writeUInt16LE(filename.length, 28);
  const cd = Buffer.concat([central, filename]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG.end, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(localBlock.length, 16);
  return Buffer.concat([localBlock, cd, eocd]);
}

for (const withSignature of [true, false]) {
  test(`renombra metadata application/was y conserva descriptor ZIP ${withSignature ? 'con' : 'sin'} firma`, () => {
    const result = modifyWasMetadata(makeZip(withSignature), 'nuevo', 'publicador');
    const eocdOffset = result.length - 22;
    assert.equal(result.readUInt32LE(eocdOffset), SIG.end);
    const cdOffset = result.readUInt32LE(eocdOffset + 16);
    assert.equal(result.readUInt32LE(cdOffset), SIG.central);
    const expectedCrc = result.readUInt32LE(cdOffset + 16);
    const compressedSize = result.readUInt32LE(cdOffset + 20);
    const uncompressedSize = result.readUInt32LE(cdOffset + 24);
    const nameLength = result.readUInt16LE(26);
    const extraLength = result.readUInt16LE(28);
    const dataStart = 30 + nameLength + extraLength;
    const meta = JSON.parse(result.subarray(dataStart, dataStart + compressedSize).toString());
    assert.equal(meta['sticker-pack-name'], 'nuevo');
    assert.equal(meta['sticker-pack-publisher'], 'publicador');
    const descriptorOffset = dataStart + compressedSize;
    const offset = withSignature ? 4 : 0;
    assert.equal(result.readUInt32LE(descriptorOffset), withSignature ? SIG.descriptor : expectedCrc);
    assert.equal(result.readUInt32LE(descriptorOffset + offset), expectedCrc);
    assert.equal(result.readUInt32LE(descriptorOffset + offset + 4), compressedSize);
    assert.equal(result.readUInt32LE(descriptorOffset + offset + 8), uncompressedSize);
    assert.equal(crc32(Buffer.from(JSON.stringify(meta))), expectedCrc);
  });
}

test('rechaza metadata ZIP declarada o inflada por encima del límite de 1 MiB', () => {
  const oversizedRaw = Buffer.alloc(MAX_WAS_METADATA_BYTES + 1, 0x41);
  assert.throws(
    () => modifyWasMetadata(makeDeflatedZip(oversizedRaw), 'nuevo', 'autor'),
    /metadata del sticker supera el límite/,
  );
  assert.throws(
    () => modifyWasMetadata(makeDeflatedZip(oversizedRaw, 32), 'nuevo', 'autor'),
    (error) => error.code === 'ERR_BUFFER_TOO_LARGE',
  );
});
