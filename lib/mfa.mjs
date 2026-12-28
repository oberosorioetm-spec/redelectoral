import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(bytes = 20) {
  return base32Encode(randomBytes(bytes));
}

export function buildOtpAuthUri({ secret, username, issuer = 'Red Electoral' }) {
  const encIssuer = encodeURIComponent(issuer);
  const encAccount = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${encAccount}?secret=${encodeURIComponent(secret)}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}

function hotp(keyBuffer, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  let value = BigInt(counter);
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  const digest = createHmac('sha1', keyBuffer).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

export function generateTotpCode(secret, { timestamp = Date.now(), stepSeconds = 30, digits = 6 } = {}) {
  const key = base32Decode(secret);
  const step = Math.floor(Number(timestamp) / (stepSeconds * 1000));
  return hotp(key, step, digits);
}

export function verifyTotpCode(secret, code, { timestamp = Date.now(), stepSeconds = 30, window = 1, lastUsedStep = null } = {}) {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return { valid: false, step: null };
  const key = base32Decode(secret);
  if (!key.length) return { valid: false, step: null };
  const currentStep = Math.floor(Number(timestamp) / (stepSeconds * 1000));
  const candidateBuf = Buffer.from(cleanCode, 'utf8');
  const minStep = lastUsedStep !== null && lastUsedStep !== undefined ? Number(lastUsedStep) : null;

  for (let delta = -window; delta <= window; delta += 1) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = hotp(key, step, 6);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (expectedBuf.length === candidateBuf.length && timingSafeEqual(expectedBuf, candidateBuf)) {
      if (minStep !== null && step <= minStep) {
        return { valid: false, step: null };
      }
      return { valid: true, step };
    }
  }
  return { valid: false, step: null };
}

function hashRecoveryCode(code, salt) {
  const normalized = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digest = createHash('sha256').update(`${salt}:${normalized}`).digest('hex');
  return `${salt}:${digest}`;
}

export function generateRecoveryCodes(count = 8) {
  const plainCodes = [];
  const hashedCodes = [];
  for (let i = 0; i < count; i += 1) {
    const rawBytes = randomBytes(8);
    let chars = '';
    for (let j = 0; j < 8; j += 1) {
      chars += RECOVERY_ALPHABET[rawBytes[j] % RECOVERY_ALPHABET.length];
    }
    const formatted = `${chars.slice(0, 4)}-${chars.slice(4)}`;
    const salt = randomBytes(8).toString('hex');
    plainCodes.push(formatted);
    hashedCodes.push(hashRecoveryCode(formatted, salt));
  }
  return { plainCodes, hashedCodes };
}

export function consumeRecoveryCode(inputCode, hashedCodes) {
  const normalized = String(inputCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized || normalized.length !== 8) {
    return { valid: false, remainingHashes: Array.isArray(hashedCodes) ? [...hashedCodes] : [] };
  }
  const list = Array.isArray(hashedCodes) ? hashedCodes : [];
  let matchedIndex = -1;
  for (let i = 0; i < list.length; i += 1) {
    const stored = String(list[i] || '');
    const sep = stored.indexOf(':');
    if (sep <= 0) continue;
    const salt = stored.slice(0, sep);
    const expectedHex = stored.slice(sep + 1);
    const actualFull = hashRecoveryCode(normalized, salt);
    const actualHex = actualFull.slice(actualFull.indexOf(':') + 1);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = Buffer.from(actualHex, 'hex');
    if (expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf)) {
      matchedIndex = i;
      break;
    }
  }
  if (matchedIndex < 0) {
    return { valid: false, remainingHashes: [...list] };
  }
  const remainingHashes = list.filter((_, idx) => idx !== matchedIndex);
  return { valid: true, remainingHashes };
}
