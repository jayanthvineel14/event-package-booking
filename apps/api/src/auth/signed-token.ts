import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SignedClaims {
  /** Token type, so a queue token can never be used as an access token. */
  typ: string;
  sub: string;
  /** Expiry, seconds since the epoch. */
  exp: number;
  [claim: string]: string | number;
}

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

/** Compact HMAC-SHA256 token: base64url(JSON claims) + "." + base64url(signature). */
export function signToken(claims: SignedClaims, secret: string): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export function verifyToken(
  token: string,
  secret: string,
  expectedType: string,
  now: Date,
): SignedClaims | null {
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) {
    return null;
  }
  const expected = Buffer.from(sign(body, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (
    typeof claims !== 'object' ||
    claims === null ||
    (claims as SignedClaims).typ !== expectedType ||
    typeof (claims as SignedClaims).sub !== 'string' ||
    typeof (claims as SignedClaims).exp !== 'number' ||
    (claims as SignedClaims).exp * 1000 <= now.getTime()
  ) {
    return null;
  }
  return claims as SignedClaims;
}
