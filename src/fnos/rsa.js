/**
 * Minimal RSAES-PKCS1-v1_5 public-key encryption.
 *
 * fnOS encrypts the AES session key used for the login payload with RSA
 * PKCS#1 v1.5. WebCrypto only offers RSA-OAEP for encryption, so the encoding
 * step is implemented here on top of BigInt modular exponentiation.
 *
 * Only public-key operations are needed; there is no secret material here.
 */

import { randomBytes, utf8Encode } from './bytes.js';

/* ------------------------------------------------------------------ DER --- */

function readLength(bytes, offset) {
  let value = bytes[offset];
  offset += 1;
  if ((value & 0x80) === 0) return { length: value, next: offset };
  const count = value & 0x7f;
  if (count === 0 || count > 4) throw new Error('Invalid DER length');
  value = 0;
  for (let i = 0; i < count; i += 1) {
    value = value * 256 + bytes[offset];
    offset += 1;
  }
  return { length: value, next: offset };
}

function readTlv(bytes, offset) {
  const tag = bytes[offset];
  const { length, next } = readLength(bytes, offset + 1);
  const start = next;
  const end = start + length;
  if (end > bytes.length) throw new Error('Truncated DER structure');
  return { tag, start, end, next: end };
}

function expectTag(tlv, tag, label) {
  if (tlv.tag !== tag) throw new Error(`Unexpected DER tag for ${label}`);
}

function derIntegerBytes(bytes, tlv) {
  let start = tlv.start;
  // DER INTEGERs are signed; strip the leading zero used for positive values.
  while (start < tlv.end - 1 && bytes[start] === 0) start += 1;
  return bytes.subarray(start, tlv.end);
}

export function pemToDer(pem) {
  const text = String(pem || '');
  const match = text.match(/-----BEGIN (?:RSA )?PUBLIC KEY-----([\s\S]+?)-----END (?:RSA )?PUBLIC KEY-----/);
  if (!match) throw new Error('RSA public key is not PEM encoded');
  const body = match[1].replace(/\s+/g, '');
  const raw = atob(body);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) der[i] = raw.charCodeAt(i);
  return der;
}

/**
 * Parse a SubjectPublicKeyInfo (or a bare PKCS#1 RSAPublicKey) into BigInts.
 */
export function parseRsaPublicKey(pem) {
  const der = pemToDer(pem);
  const outer = readTlv(der, 0);
  expectTag(outer, 0x30, 'subjectPublicKeyInfo');

  let offset = outer.start;
  let first = readTlv(der, offset);

  let keySeq;
  if (first.tag === 0x30) {
    // SPKI: AlgorithmIdentifier, then BIT STRING containing RSAPublicKey.
    offset = first.next;
    const bitString = readTlv(der, offset);
    expectTag(bitString, 0x03, 'subjectPublicKey');
    // First content byte is the number of unused bits (0 for DER key material).
    keySeq = readTlv(der, bitString.start + 1);
  } else {
    keySeq = outer;
  }

  expectTag(keySeq, 0x30, 'rsaPublicKey');
  let inner = keySeq.start;
  const modulusTlv = readTlv(der, inner);
  expectTag(modulusTlv, 0x02, 'modulus');
  inner = modulusTlv.next;
  const exponentTlv = readTlv(der, inner);
  expectTag(exponentTlv, 0x02, 'exponent');

  const modulus = bytesToBigInt(derIntegerBytes(der, modulusTlv));

  return {
    modulus,
    exponent: bytesToBigInt(derIntegerBytes(der, exponentTlv)),
    // DER INTEGER may carry a leading 0x00 sign byte; use the real bit length.
    size: Math.ceil(modulus.toString(2).length / 8),
  };
}

/* --------------------------------------------------------------- BigInt --- */

function bytesToBigInt(bytes) {
  if (bytes.length === 0) return 0n;
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return BigInt(`0x${hex}`);
}

function bigIntToBytes(value, length) {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  const raw = new Uint8Array(hex.length / 2);
  for (let i = 0; i < raw.length; i += 1) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (raw.length > length) {
    const trimmed = raw.subarray(raw.length - length);
    return new Uint8Array(trimmed);
  }
  if (raw.length < length) {
    const padded = new Uint8Array(length);
    padded.set(raw, length - raw.length);
    return padded;
  }
  return raw;
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let factor = base % modulus;
  let exp = exponent;
  while (exp > 0n) {
    if (exp & 1n) result = (result * factor) % modulus;
    exp >>= 1n;
    factor = (factor * factor) % modulus;
  }
  return result;
}

/* --------------------------------------------------------------- PKCS#1 --- */

/**
 * RSAES-PKCS1-v1_5 encryption of `message` (a string or Uint8Array).
 * Returns the raw ciphertext bytes (modulus length).
 */
export function rsaEncryptPkcs1(pem, message) {
  const messageBytes = typeof message === 'string' ? utf8Encode(message) : message;
  const { modulus, exponent, size } = parseRsaPublicKey(pem);
  const k = size;

  if (messageBytes.length > k - 11) {
    throw new Error('Message too long for RSA PKCS#1 v1.5');
  }

  const paddingLength = k - messageBytes.length - 3;
  const padding = new Uint8Array(paddingLength);
  // Non-zero random padding bytes, as required by RFC 8017 (EM = 00 02 PS 00 M).
  const random = randomBytes(paddingLength + 16);
  let filled = 0;
  for (let i = 0; i < random.length && filled < paddingLength; i += 1) {
    if (random[i] !== 0) {
      padding[filled] = random[i];
      filled += 1;
    }
  }
  while (filled < paddingLength) {
    padding[filled] = 1;
    filled += 1;
  }

  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  em.set(padding, 2);
  em[2 + paddingLength] = 0x00;
  em.set(messageBytes, 3 + paddingLength);

  const m = bytesToBigInt(em);
  const c = modPow(m, exponent, modulus);
  return bigIntToBytes(c, k);
}
