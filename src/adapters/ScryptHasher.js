'use strict';
const crypto = require('node:crypto');

// N=2^14, r=8, p=1: 16 MiB per hash, inside Node's default scrypt maxmem of 32 MiB.
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

function scrypt(password, salt, n, r, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEYLEN, { N: n, r, p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** IPasswordHasher with node:crypto scrypt. Stored form: "scrypt$N$r$p$<salt b64>$<key b64>". */
class ScryptHasher {
  async hash(password) {
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt, N, R, P);
    return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
  }

  async verify(password, stored) {
    const parts = typeof stored === 'string' ? stored.split('$') : [];
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [n, r, p] = parts.slice(1, 4).map(Number);
    const expected = Buffer.from(parts[5], 'base64');
    const key = await scrypt(password, Buffer.from(parts[4], 'base64'), n, r, p);
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  }
}

/** IRandom with node:crypto. */
const cryptoRandom = Object.freeze({ token: (bytes = 32) => crypto.randomBytes(bytes).toString('base64url') });

/**
 * A function that makes a short fingerprint of a text (IDigest); it stands for an address in the text for the AI assistant.
 * With a random key of this process: without it, the few billion IPv4 addresses could simply be tried out.
 */
const cryptoDigest = () => {
  const key = crypto.randomBytes(32);
  return (text) => crypto.createHmac('sha256', key).update(text).digest('hex').slice(0, 16);
};

module.exports = { ScryptHasher, cryptoRandom, cryptoDigest };
