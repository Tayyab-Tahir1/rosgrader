import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function secretKey(): Buffer {
  const raw = process.env.ROSGRADER_SECRET_KEY;
  if (!raw) {
    throw new Error("ROSGRADER_SECRET_KEY is not set");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("ROSGRADER_SECRET_KEY must decode to 32 bytes (base64)");
  }
  return key;
}

/** AES-256-GCM encrypt to the envelope `v1.<iv>.<tag>.<ciphertext>` (base64url parts). */
export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, secretKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

/** Decrypt an envelope produced by `encrypt`; throws on tampering or a wrong key. */
export function decrypt(envelope: string): string {
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Unsupported or malformed envelope");
  }
  const [, iv, tag, ct] = parts.map((p) => Buffer.from(p, "base64url"));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Unsupported or malformed envelope");
  }
  const decipher = createDecipheriv(ALGORITHM, secretKey(), iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

/** Cryptographically random token, base64url encoded. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** SHA-256 hex digest of a UTF-8 string. */
export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
