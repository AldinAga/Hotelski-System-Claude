import { cookieOptions } from './auth.controller';

describe('cookieOptions', () => {
  it('HOTEL_ENV=production: Secure even over plain http with no forwarded proto', () => {
    expect(cookieOptions({ secure: false }, { HOTEL_ENV: 'production' }).secure).toBe(true);
    expect(cookieOptions({ secure: false }, { HOTEL_ENV: ' production ' }).secure).toBe(true);
    expect(cookieOptions({ secure: true }, { HOTEL_ENV: 'production' }).secure).toBe(true);
  });

  it('staging and development follow the request (https only)', () => {
    for (const HOTEL_ENV of ['staging', 'development', undefined]) {
      expect(cookieOptions({ secure: false }, { HOTEL_ENV }).secure).toBe(false);
      expect(cookieOptions({ secure: true }, { HOTEL_ENV }).secure).toBe(true);
    }
  });

  it('keeps HttpOnly, SameSite=Strict and the root path', () => {
    expect(cookieOptions({ secure: false }, { HOTEL_ENV: 'production' })).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/' });
  });
});
