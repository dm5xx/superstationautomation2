'use strict';
const zlib = require('node:zlib');
const { validConfig } = require('./fixtures');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');

/** Issues of the valid test configuration after `change`. */
function validateConfig(change) {
  const c = validConfig();
  change(c);
  return new ConfigValidator().validate(c);
}

/** Reads an archive the way other programs do: over the directory at the end. @returns {Object<string, Buffer>} */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  const out = {};
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const name = buf.toString('utf8', at + 46, at + 46 + buf.readUInt16LE(at + 28));
    const local = buf.readUInt32LE(at + 42);
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = zlib.inflateRawSync(buf.subarray(from, from + buf.readUInt32LE(at + 20)));
    if (zlib.crc32(data) !== buf.readUInt32LE(at + 16)) throw new Error(`${name}: wrong checksum`);
    out[name] = data;
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

module.exports = { validateConfig, unzip };
