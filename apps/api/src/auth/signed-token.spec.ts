import { signToken, verifyToken } from './signed-token.js';

const secret = 'a-test-secret-that-is-long-enough-123456';
const now = new Date('2027-06-01T12:00:00Z');
const exp = Math.floor(now.getTime() / 1000) + 60;

describe('signed tokens', () => {
  it('round-trips claims', () => {
    const token = signToken({ typ: 'access', sub: 'customer-1', exp }, secret);
    expect(verifyToken(token, secret, 'access', now)).toEqual({
      typ: 'access',
      sub: 'customer-1',
      exp,
    });
  });

  it('rejects tampered, foreign, expired and mistyped tokens', () => {
    const token = signToken({ typ: 'access', sub: 'customer-1', exp }, secret);
    const [body, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ typ: 'access', sub: 'admin', exp })).toString(
      'base64url',
    );
    expect(verifyToken(`${forged}.${signature}`, secret, 'access', now)).toBeNull();
    expect(verifyToken(token, `${secret}-other`, 'access', now)).toBeNull();
    expect(verifyToken(token, secret, 'access', new Date((exp + 1) * 1000))).toBeNull();
    expect(verifyToken(token, secret, 'queue', now)).toBeNull();
    expect(verifyToken(`${body}`, secret, 'access', now)).toBeNull();
    expect(verifyToken('not-a-token', secret, 'access', now)).toBeNull();
  });
});
