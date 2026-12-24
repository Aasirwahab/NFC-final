import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Autopilot's secrets, all from the one dedicated AUTOPILOT_SECRET_KEY, each with its own derived
 * key. Changing that key signs every mailbox out and ends old opt-out links, so it is not rotated
 * casually. Nothing here logs, and no error carries the text it was given.
 */
const derive = (secret: string, use: 'mailbox-token' | 'oauth-state' | 'opt-out') =>
  Buffer.from(hkdfSync('sha256', secret, 'insignar-autopilot', use, 32));

const VERSION = 'v1';

/** AES-256-GCM. `context` is bound in, so one rep's token cannot be read as another's. */
export function seal(
  secret: string,
  use: 'mailbox-token' | 'oauth-state',
  context: string,
  plain: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(secret, use), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`;
}

/** The text, or null for anything altered, of another rep, or under another key. */
export function open(
  secret: string,
  use: 'mailbox-token' | 'oauth-state',
  context: string,
  sealed: string | null | undefined,
): string | null {
  if (!sealed?.startsWith(`${VERSION}.`)) return null;
  const raw = Buffer.from(sealed.slice(VERSION.length + 1), 'base64url');
  if (raw.length < 28) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', derive(secret, use), raw.subarray(0, 12), {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const MAC_BYTES = 16;

/**
 * The opt-out link's token: which rep, and the hash of the address, signed. It holds no address and
 * no lead id, so it keeps working after the lead is erased and gives nothing away if forwarded.
 */
export function optOutToken(secret: string, userId: string, addressHash: string): string {
  const payload = Buffer.concat([
    Buffer.from(userId.replaceAll('-', ''), 'hex'),
    Buffer.from(addressHash, 'hex'),
  ]);
  if (payload.length !== 48) throw new Error('opt-out token needs a rep id and an address hash');
  const mac = createHmac('sha256', derive(secret, 'opt-out')).update(payload).digest();
  return Buffer.concat([payload, mac.subarray(0, MAC_BYTES)]).toString('base64url');
}

export function readOptOutToken(
  secret: string,
  token: string,
): { userId: string; addressHash: string } | null {
  if (!/^[\w-]{86}$/.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== 48 + MAC_BYTES || raw.toString('base64url') !== token) return null;
  const payload = raw.subarray(0, 48);
  const mac = createHmac('sha256', derive(secret, 'opt-out')).update(payload).digest();
  if (!timingSafeEqual(mac.subarray(0, MAC_BYTES), raw.subarray(48))) return null;
  const id = payload.subarray(0, 16).toString('hex');
  return {
    userId: id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
    addressHash: payload.subarray(16).toString('hex'),
  };
}
