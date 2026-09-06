// AES-256-GCM encryption for platform credentials at rest.
// The key comes from TOKEN_ENCRYPTION_KEY (32 bytes, base64). Ciphertext format:
//   base64(iv[12] || authTag[16] || ciphertext)
// Tokens are NEVER written to the DB or logs in plaintext.

import crypto from "node:crypto";
import type { AdapterCreds } from "@/lib/adapters/types";

const ALGO = "aes-256-gcm";

function key(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY;
  if (!raw) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) {
    throw new Error(
      `TOKEN_ENCRYPTION_KEY must decode to 32 bytes (got ${buf.length}). Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }
  return buf;
}

export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decrypt(payload: string): string {
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = crypto.createDecipheriv(ALGO, key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function encryptCreds(creds: AdapterCreds): string {
  return encrypt(JSON.stringify(creds));
}

export function decryptCreds(payload: string | null | undefined): AdapterCreds {
  if (!payload) return {};
  return JSON.parse(decrypt(payload)) as AdapterCreds;
}
