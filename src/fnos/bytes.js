/**
 * Small byte/base64 helpers shared by the fnOS client and the RSA implementation.
 * Works in Chrome extension service workers and in Node >= 18 (both expose
 * btoa/atob and TextEncoder/TextDecoder).
 */

const CHUNK = 0x8000;

export function utf8Encode(str) {
  return new TextEncoder().encode(str);
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function randomBytes(length) {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

