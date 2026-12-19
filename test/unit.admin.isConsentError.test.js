import { describe, it, expect } from 'vitest';
import { isConsentError } from '../src/resolvers/admin.js';

describe('isConsentError', () => {
  it('is true for the Forge consent error by name', () => {
    expect(isConsentError({ name: 'NeedsAuthenticationError' })).toBe(true);
    expect(isConsentError({ name: 'NEEDS_AUTHENTICATION_ERR' })).toBe(true);
  });

  it('is true for the consent error code', () => {
    expect(isConsentError({ code: 'NEEDS_AUTHENTICATION_ERR' })).toBe(true);
  });

  it('is false for other errors', () => {
    expect(isConsentError(new Error('needs authentication'))).toBe(false);
    expect(isConsentError({ name: 'TypeError', code: 'ECONNRESET' })).toBe(false);
  });

  it('is false for nothing', () => {
    expect(isConsentError(null)).toBe(false);
    expect(isConsentError(undefined)).toBe(false);
  });

  it('matches names exactly, not by case', () => {
    expect(isConsentError({ name: 'needsauthenticationerror' })).toBe(false);
  });
});
