// Hashing and code generation.
//
// Addresses are keyed with an HMAC rather than a bare digest on purpose: a
// @pitt.edu address is usually a predictable function of someone's name, so a
// plain SHA-256 of one is recoverable from any student roster. HMAC under a
// secret pepper keeps the "is this address already claimed?" lookup working
// while making a leaked table useless on its own.

const encoder = new TextEncoder();

/** @type {Map<string, Promise<CryptoKey>>} */
const keyCache = new Map();

/**
 * Imports the pepper as an HMAC key, memoized for the life of the isolate.
 *
 * @param {string} pepper The EMAIL_HASH_PEPPER secret.
 * @return {Promise<CryptoKey>} The imported key.
 */
function hmacKey(pepper) {
  let pending = keyCache.get(pepper);
  if (!pending) {
    pending = crypto.subtle.importKey(
      'raw',
      encoder.encode(pepper),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    keyCache.set(pepper, pending);
  }
  return pending;
}

/**
 * Computes a hex HMAC-SHA-256 digest.
 *
 * @param {string} pepper The secret key.
 * @param {string} message The message to sign.
 * @return {Promise<string>} A 64-character hex digest.
 */
async function hmacHex(pepper, message) {
  const key = await hmacKey(pepper);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Hashes a normalized address into its storage key.
 *
 * @param {string} pepper The EMAIL_HASH_PEPPER secret.
 * @param {string} email A normalized address.
 * @return {Promise<string>} The lookup hash.
 */
export function hashEmail(pepper, email) {
  return hmacHex(pepper, `email:${email}`);
}

/**
 * Hashes a verification code.
 *
 * The guild and user are folded into the message so a hash captured for one
 * member cannot be replayed against another member's pending row.
 *
 * @param {string} pepper The EMAIL_HASH_PEPPER secret.
 * @param {string} guildId The guild the code was issued in.
 * @param {string} userId The member the code was issued to.
 * @param {string} code The six-digit code.
 * @return {Promise<string>} The stored hash.
 */
export function hashCode(pepper, guildId, userId, code) {
  return hmacHex(pepper, `code:${guildId}:${userId}:${String(code).trim()}`);
}

/**
 * Generates a uniformly distributed six-digit code.
 *
 * Rejection sampling rather than a plain modulo, so the low digits are not
 * measurably more likely than the high ones.
 *
 * @return {string} Six digits, zero padded.
 */
export function generateCode() {
  const buffer = new Uint32Array(1);
  const limit = 4_294_000_000; // Largest multiple of 1e6 below 2**32.
  let value;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return String(value % 1_000_000).padStart(6, '0');
}

/**
 * Compares two hex digests without leaking their difference through timing.
 *
 * @param {string} a First digest.
 * @param {string} b Second digest.
 * @return {boolean} True when equal.
 */
export function timingSafeEqual(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}
