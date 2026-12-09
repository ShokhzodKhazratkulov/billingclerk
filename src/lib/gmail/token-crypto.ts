/**
 * AES-256-GCM envelope encryption for Gmail OAuth tokens.
 *
 * The encryption key is application infrastructure, not tenant data. It is kept
 * in GMAIL_TOKEN_ENCRYPTION_KEY as exactly 32 base64-encoded bytes. Each token
 * gets a fresh 96-bit IV and authentication tag. Tenant/account/token identity
 * is authenticated as AAD, so moving a ciphertext to a different org or mailbox
 * makes decryption fail. The versioned envelope keeps a future key-rotation path.
 */
import "server-only";
import crypto from "crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function encryptionKey(): Buffer {
  const raw = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  if (!raw) throw new Error("Gmail token encryption is not configured");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes");
  }
  return key;
}

/** Purpose-separated infrastructure key derived from the Gmail root secret. */
export function deriveGmailInfrastructureKey(purpose: string): Buffer {
  if (!/^[a-z0-9:_-]{1,80}$/.test(purpose)) {
    throw new Error("Invalid Gmail infrastructure key purpose");
  }
  return crypto
    .createHmac("sha256", encryptionKey())
    .update(`billingclerk:gmail-key:${purpose}`, "utf8")
    .digest();
}

function aad(context: string): Buffer {
  if (!context) throw new Error("Gmail token encryption context is required");
  return Buffer.from(`billingclerk:gmail-token:${context}`, "utf8");
}

export function encryptGmailToken(plaintext: string, context: string): string {
  if (!plaintext) throw new Error("Cannot encrypt an empty Gmail token");
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(aad(context));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptGmailToken(envelope: string, context: string): string {
  const [version, ivRaw, tagRaw, ciphertextRaw, extra] = envelope.split(".");
  if (
    extra !== undefined ||
    version !== VERSION ||
    !ivRaw ||
    !tagRaw ||
    !ciphertextRaw
  ) {
    throw new Error("Invalid Gmail token envelope");
  }
  const iv = Buffer.from(ivRaw, "base64url");
  const tag = Buffer.from(tagRaw, "base64url");
  const ciphertext = Buffer.from(ciphertextRaw, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error("Invalid Gmail token envelope");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAAD(aad(context));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}
