/**
 * fnOS login/request cryptography.
 *
 * Login:
 *   1. encrypt the JSON login payload with AES-256-CBC (PKCS#7) using a fresh
 *      random 32-byte key and 16-byte IV;
 *   2. encrypt that AES key with the server RSA public key (PKCS#1 v1.5);
 *   3. send { req: "encrypted", iv, rsa, aes }.
 *
 * Requests after login are signed: base64(HMAC-SHA256(json)) + json, where the
 * HMAC key is base64-decoded from the secret returned by the server.
 */

import { base64ToBytes, bytesToBase64, randomBytes, utf8Encode } from './bytes.js';
import { rsaEncryptPkcs1 } from './rsa.js';

/** Decrypt the login response `secret` and return it as a base64 string. */
export async function decryptLoginSecret(secretB64, aesKey, iv) {
  const plain = await aesCbcDecrypt(aesKey, iv, base64ToBytes(secretB64));
  return bytesToBase64(plain);
}

/** Sign a compact JSON string, returning the value to put in front of it. */
export async function signPayload(secretB64, jsonString) {
  const hmacKey = base64ToBytes(secretB64);
  const key = await crypto.subtle.importKey(
    'raw',
    hmacKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, utf8Encode(jsonString));
  return bytesToBase64(new Uint8Array(signature));
}

export async function aesCbcEncrypt(keyBytes, ivBytes, plaintextBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, key, plaintextBytes);
  return new Uint8Array(ciphertext);
}

export async function aesCbcDecrypt(keyBytes, ivBytes, ciphertextBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, ciphertextBytes);
  return new Uint8Array(plaintext);
}

/**
 * Build the encrypted login frame for a fresh connection.
 * Returns { frame, aesKey, iv } — aesKey/iv are needed to decrypt `secret`.
 */
export async function buildLoginFrame({ publicKeyPem, sessionId, reqid, user, password, deviceId, deviceName }) {
  const aesKey = randomBytes(32);
  const iv = randomBytes(16);

  const payload = {
    reqid,
    user,
    password,
    stay: true,
    deviceType: 'Browser',
    deviceName,
    did: deviceId,
    req: 'user.login',
    si: sessionId,
  };

  const ciphertext = await aesCbcEncrypt(aesKey, iv, utf8Encode(JSON.stringify(payload)));
  const rsa = rsaEncryptPkcs1(publicKeyPem, aesKey);
  const frame = {
    req: 'encrypted',
    iv: bytesToBase64(iv),
    rsa: bytesToBase64(rsa),
    aes: bytesToBase64(ciphertext),
  };

  return { frame, aesKey, iv };
}

export function generateDeviceId() {
  const time = Date.now().toString(36);
  const random = bytesToBase64(randomBytes(12)).replace(/[+/=]/g, '').toLowerCase();
  return `${time}-${random.slice(0, 15)}`;
}

export function generateReqid() {
  // fnOS only needs a unique request id; the official SDK uses
  // timestamp + 12 random hex chars.
  const random = randomBytes(6);
  let hex = '';
  for (const byte of random) hex += byte.toString(16).padStart(2, '0');
  return `${Date.now()}${hex}`;
}
