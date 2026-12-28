'use strict';
const crypto = require('node:crypto');

/** Public half of the maintainer's signing key (Ed25519, SPKI DER, base64); the private half never leaves the
 * development PC (tools/publish-web.js). A package nobody signed with it is never installed. */
const PUBLIC_KEY = 'MCowBQYDK2VwAyEAOonpm9K1cPsWZqaT2m6DYk1LomC0QBzqGY1UbkOx3eY=';
const MAX_BYTES = 100 * 1024 * 1024;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

/** What is signed: version and content belong together, so an old package cannot be offered as a new version. */
const message = (version, sha256) => Buffer.from(`ssa2-linux-package\n${version}\n${sha256}\n`);

const keyOf = (spki) => crypto.createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });

/** {file, size, sha256, signature} of latest.json, or null when anything looks wrong. */
function parsePackage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { file, size, sha256, signature } = raw;
  if (typeof file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.tar\.gz$/.test(file)) return null;
  if (!Number.isInteger(size) || size < 1 || size > MAX_BYTES) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return null;
  return { file, size, sha256, signature };
}

function sign(version, sha256, privateKeyPem) {
  return crypto.sign(null, message(version, sha256), privateKeyPem).toString('base64');
}

/** Throws unless `signature` covers exactly this version and content hash. */
function verify({ version, sha256, signature }, publicKey = PUBLIC_KEY) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('update package: bad version');
  if (!parsePackage({ file: 'x.tar.gz', size: 1, sha256, signature })) throw new Error('update package: bad description');
  if (!crypto.verify(null, message(version, sha256), keyOf(publicKey), Buffer.from(signature, 'base64'))) {
    throw new Error('update package: the signature is not valid');
  }
}

module.exports = { PUBLIC_KEY, MAX_BYTES, VERSION, parsePackage, sign, verify };
