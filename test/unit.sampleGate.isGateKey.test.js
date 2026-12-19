import { describe, it, expect } from 'vitest';
import { isGateKey, GATE_MODULE_KEY } from '../src/resolvers/sampleGate.js';

const key = (appId, env = 'env-1') => `ari:cloud:ecosystem::extension/${appId}/${env}/static/${GATE_MODULE_KEY}`;

describe('isGateKey', () => {
  it('matches a key that ends with the gate module', () => {
    expect(isGateKey(key('app-1'))).toBe(true);
  });

  it('rejects a key for another module', () => {
    expect(isGateKey('ari:cloud:ecosystem::extension/app-1/env-1/static/some-other-validator')).toBe(false);
  });

  it('rejects a key that only contains the module name in the middle', () => {
    expect(isGateKey(`${key('app-1')}-copy`)).toBe(false);
  });

  it('requires the app id when one is known', () => {
    expect(isGateKey(key('app-1'), { appId: 'app-1' })).toBe(true);
    expect(isGateKey(key('app-2'), { appId: 'app-1' })).toBe(false);
  });

  it('accepts any app when the identity has no app id', () => {
    expect(isGateKey(key('app-2'), {})).toBe(true);
    expect(isGateKey(key('app-2'), { appId: '' })).toBe(true);
  });

  it('rejects empty, null and undefined keys', () => {
    expect(isGateKey('')).toBe(false);
    expect(isGateKey(null)).toBe(false);
    expect(isGateKey(undefined)).toBe(false);
  });
});
