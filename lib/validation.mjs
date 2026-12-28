const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHAR_NO_NL_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const CONTROL_CHAR_ALLOW_NL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;
const POSITIVE_INT_STR_RE = /^\d+$/;
const SUPPORTER_DOC_RE = /^[A-Z0-9]{4,30}$/;
const DOCUMENT_TEXT_RE = /^[A-Za-z0-9.\- ]{4,30}$/;
const PHONE_CHARS_RE = /^[0-9+\-() ]+$/;
const PHONE_MIN_DIGITS_RE = /^(?:.*\d){6,}/;
const POLLING_TABLE_RE = /^[A-Za-z0-9\- ]{1,30}$/;
const SYNC_SINCE_RE = /^[a-f0-9]{1,64}$/i;
const FORMULA_PREFIX_RE = /^(?:[\t\r\n ]*[=+\-@]|[\t\r\n])/;

const DANGEROUS_EXT_RE = /\.(?:exe|js|mjs|cjs|svg|html|htm|xhtml|php|phtml|sh|bash|bat|cmd|ps1|vbs|jar|dll|com|pif|scr|msi|hta)(?:\.|$)/i;
const ACTIVE_CSV_TAG_RE = /<\s*(?:script|svg|iframe|object|embed)\b/i;

const MIME_ALLOWLIST_BY_EXT = Object.freeze({
  '.xlsx': new Set([
    '',
    'application/octet-stream',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ]),
  '.csv': new Set([
    '',
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.ms-excel',
  ]),
});

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function createValidationError(message) {
  return Object.assign(new Error(message), { status: 400, expose: true });
}

export function hasUnsafeControlChars(str, { allowNewlines = false } = {}) {
  if (typeof str !== 'string') return true;
  return allowNewlines ? CONTROL_CHAR_ALLOW_NL_RE.test(str) : CONTROL_CHAR_NO_NL_RE.test(str);
}

function sanitizeNode(value, depth, limits) {
  if (depth > limits.maxDepth) {
    throw createValidationError('La solicitud excede la profundidad máxima permitida.');
  }
  if (value === null || value === undefined) return value;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) {
      throw createValidationError('La solicitud contiene un valor numérico no válido.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > limits.maxArrayLength) {
      throw createValidationError('La solicitud contiene demasiados elementos en una lista.');
    }
    return value.map((item) => sanitizeNode(item, depth + 1, limits));
  }
  if (kind === 'object') {
    const keys = Object.keys(value);
    if (keys.length > limits.maxKeys) {
      throw createValidationError('La solicitud contiene demasiados campos.');
    }
    const clean = {};
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw createValidationError('La solicitud contiene claves no permitidas.');
      }
      clean[key] = sanitizeNode(value[key], depth + 1, limits);
    }
    return clean;
  }
  throw createValidationError('La solicitud contiene un tipo de dato no válido.');
}

export function sanitizeJsonPayload(value, { maxDepth = 10, maxKeys = 100, maxArrayLength = 500 } = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw createValidationError('El cuerpo JSON debe ser un objeto válido.');
  }
  return sanitizeNode(value, 0, { maxDepth, maxKeys, maxArrayLength });
}

export function validateUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.trim();
  if (hasUnsafeControlChars(username)) return null;
  return USERNAME_RE.test(username) ? username : null;
}

export function validatePassword(value) {
  if (typeof value !== 'string') return false;
  if (value.length < 12 || value.length > 128) return false;
  if (value.trim().length < 12) return false;
  if (hasUnsafeControlChars(value)) return false;
  return true;
}

export function validateName(value, maxLength = 80) {
  if (typeof value !== 'string') return null;
  if (hasUnsafeControlChars(value)) return null;
  const name = value.trim();
  return name.length >= 2 && name.length <= maxLength ? name : null;
}

export function formatPersonName(value = '') {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((word) => word.replace(/(^|[-'])(\p{L})(\p{L}*)/gu, (_, sep, first, rest) =>
      `${sep}${first.toLocaleUpperCase('es-CO')}${rest.toLocaleLowerCase('es-CO')}`
    ))
    .join(' ');
}

export function validatePersonName(value, maxLength = 80) {
  const name = validateName(value, maxLength);
  return name ? formatPersonName(name) : null;
}

export function toPositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || typeof value === 'object') {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!POSITIVE_INT_STR_RE.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num >= 1 ? num : null;
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 ? value : null;
  }
  return null;
}

export function parseBoundedInt(value, { min = 0, max = 1_000_000 } = {}) {
  if (typeof value === 'boolean' || value === null || value === undefined || typeof value === 'object') {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num >= min && num <= max ? num : null;
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
  }
  return null;
}

export function normalizeSupporterDoc(raw) {
  let source = null;
  if (typeof raw === 'string') {
    if (hasUnsafeControlChars(raw)) return null;
    source = raw;
  } else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    source = String(raw);
  } else {
    return null;
  }
  const cleaned = source.trim().replace(/[\s.-]+/g, '').toUpperCase();
  return SUPPORTER_DOC_RE.test(cleaned) ? cleaned : null;
}

export function validateDocumentText(value) {
  if (typeof value !== 'string') return null;
  if (hasUnsafeControlChars(value)) return null;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  return DOCUMENT_TEXT_RE.test(cleaned) ? cleaned : null;
}

export function validatePhone(value, { min = 6, max = 25 } = {}) {
  if (typeof value !== 'string') return null;
  if (hasUnsafeControlChars(value)) return null;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (cleaned.length < min || cleaned.length > max) return null;
  if (!PHONE_CHARS_RE.test(cleaned) || !PHONE_MIN_DIGITS_RE.test(cleaned)) return null;
  return cleaned;
}

export function validatePollingPlace(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') {
    return { ok: false, error: 'El puesto de votación no es válido.' };
  }
  if (hasUnsafeControlChars(value)) {
    return { ok: false, error: 'El puesto de votación contiene caracteres no permitidos.' };
  }
  const cleaned = value.trim();
  if (!cleaned) return { ok: true, value: null };
  if (cleaned.length > 120) {
    return { ok: false, error: 'El puesto de votación no puede superar 120 caracteres.' };
  }
  return { ok: true, value: cleaned };
}

export function validatePollingTable(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  let source = '';
  if (typeof value === 'string') {
    if (hasUnsafeControlChars(value)) {
      return { ok: false, error: 'La mesa de votación contiene caracteres no permitidos.' };
    }
    source = value.trim();
  } else if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    source = String(value);
  } else {
    return { ok: false, error: 'La mesa de votación no es válida.' };
  }
  if (!source) return { ok: true, value: null };
  if (!POLLING_TABLE_RE.test(source)) {
    return { ok: false, error: 'La mesa de votación debe tener entre 1 y 30 caracteres válidos.' };
  }
  return { ok: true, value: source };
}

export function validateEnum(value, allowedSet) {
  if (typeof value !== 'string') return false;
  if (hasUnsafeControlChars(value)) return false;
  return allowedSet.has(value.trim());
}

export function validateSyncSince(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return SYNC_SINCE_RE.test(trimmed) ? trimmed : null;
}

export function sanitizeSpreadsheetCell(val) {
  const raw = val === null || val === undefined
    ? ''
    : String(val).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function startsWithBytes(bytes, prefix) {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

export function validateUploadedFile({
  filename,
  mimeType = '',
  buffer,
  maxBytes = 5 * 1024 * 1024,
  allowedExtensions = ['.xlsx', '.csv'],
} = {}) {
  if (typeof filename !== 'string' || !filename.trim() || hasUnsafeControlChars(filename)) {
    return { ok: false, error: 'Nombre de archivo no válido.' };
  }
  const cleanName = filename.trim();
  if (cleanName.includes('/') || cleanName.includes('\\') || cleanName.includes('..')) {
    return { ok: false, error: 'Nombre de archivo no permitido.' };
  }
  if (DANGEROUS_EXT_RE.test(cleanName)) {
    return { ok: false, error: 'El tipo de archivo no está permitido por seguridad.' };
  }

  const dotIdx = cleanName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === cleanName.length - 1) {
    return { ok: false, error: 'El archivo debe tener una extensión válida.' };
  }
  const extension = cleanName.slice(dotIdx).toLowerCase();
  const normalizedAllowed = new Set(allowedExtensions.map((ext) => String(ext).toLowerCase()));
  if (!normalizedAllowed.has(extension)) {
    return { ok: false, error: `Extensión no permitida. Usa: ${[...normalizedAllowed].join(', ')}.` };
  }

  if (!(buffer instanceof Uint8Array)) {
    return { ok: false, error: 'Contenido de archivo no válido.' };
  }
  if (buffer.byteLength === 0) {
    return { ok: false, error: 'El archivo está vacío.' };
  }
  if (buffer.byteLength > maxBytes) {
    return { ok: false, error: `El archivo supera el tamaño máximo permitido (${Math.ceil(maxBytes / (1024 * 1024))} MB).` };
  }

  const cleanMime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
  const allowedMimes = MIME_ALLOWLIST_BY_EXT[extension];
  if (allowedMimes && !allowedMimes.has(cleanMime)) {
    return { ok: false, error: 'El tipo MIME del archivo no coincide con su extensión.' };
  }

  if (extension === '.xlsx') {
    if (!startsWithBytes(buffer, [0x50, 0x4B, 0x03, 0x04])) {
      return { ok: false, error: 'El archivo .xlsx no tiene una firma ZIP/Office válida.' };
    }
  } else if (extension === '.csv') {
    const sampleLen = Math.min(buffer.byteLength, 65_536);
    for (let i = 0; i < sampleLen; i += 1) {
      if (buffer[i] === 0x00) {
        return { ok: false, error: 'El archivo .csv contiene bytes binarios no permitidos.' };
      }
    }
    if (
      startsWithBytes(buffer, [0x4D, 0x5A]) // MZ (PE/EXE)
      || startsWithBytes(buffer, [0x7F, 0x45, 0x4C, 0x46]) // ELF
      || startsWithBytes(buffer, [0x50, 0x4B, 0x03, 0x04]) // ZIP/XLSX
      || startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2D]) // %PDF-
    ) {
      return { ok: false, error: 'El archivo .csv contiene una firma binaria no válida.' };
    }
    const textSample = textDecoder.decode(buffer.subarray(0, sampleLen));
    if (ACTIVE_CSV_TAG_RE.test(textSample)) {
      return { ok: false, error: 'El archivo .csv contiene etiquetas HTML o scripts no permitidos.' };
    }
  }

  return { ok: true, extension, size: buffer.byteLength };
}
