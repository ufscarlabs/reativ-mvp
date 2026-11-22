// Criptografia de dados sensíveis (LGPD art. 11): AES-256-GCM por campo,
// HMAC para comparar "mesma causa" sem revelar o CID, scrypt para senhas.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

function loadMasterKey() {
  if (config.masterKeyHex) return Buffer.from(config.masterKeyHex, 'hex');
  const keyFile = path.join(config.dataDir, '.key');
  if (!fs.existsSync(keyFile)) {
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
}

const MASTER = loadMasterKey();
// Chaves derivadas: uma para cifrar, outra para HMAC (separação de propósito).
const ENC_KEY = crypto.createHmac('sha256', MASTER).update('reativ:enc').digest();
const MAC_KEY = crypto.createHmac('sha256', MASTER).update('reativ:mac').digest();

export function encrypt(plain) {
  if (plain === null || plain === undefined) return null;
  const buf = Buffer.isBuffer(plain) ? plain : Buffer.from(String(plain), 'utf8');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

export function decryptBuffer(blob) {
  if (!blob) return null;
  const b = Buffer.from(blob);
  const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

export function decrypt(blob) {
  const b = decryptBuffer(blob);
  return b ? b.toString('utf8') : null;
}

/** Grupo de causa: categoria do CID-10 (ex.: "M54.5" -> "M54"). */
export function cidGrupo(cid) {
  if (!cid) return null;
  const m = String(cid).toUpperCase().replace(/\s/g, '').match(/^([A-Z]\d{2})/);
  return m ? m[1] : null;
}

/** Hash opaco do grupo de causa: permite ao motor de regras comparar sem expor o CID. */
export function causaHash(cid) {
  const g = cidGrupo(cid);
  if (!g) return null;
  return crypto.createHmac('sha256', MAC_KEY).update(g).digest('hex').slice(0, 32);
}

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [, saltHex, hHex] = String(stored).split('$');
  if (!saltHex || !hHex) return false;
  const h = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(h, Buffer.from(hHex, 'hex'));
}

export function randomToken(n = 32) {
  return crypto.randomBytes(n).toString('base64url');
}
