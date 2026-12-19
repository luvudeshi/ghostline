import { describe, it, expect } from 'vitest';
import { envModels } from '../src/resolvers/admin.js';

describe('envModels', () => {
  it('reads both model variables', () => {
    expect(envModels({ GHOSTLINE_MODEL_LIVE: 'model-a', GHOSTLINE_MODEL_AUDIT: 'model-b' })).toEqual({ live: 'model-a', audit: 'model-b' });
  });

  it('trims spaces around the values', () => {
    expect(envModels({ GHOSTLINE_MODEL_LIVE: '  model-a \n', GHOSTLINE_MODEL_AUDIT: '\tmodel-b' })).toEqual({ live: 'model-a', audit: 'model-b' });
  });

  it('returns null for unset, empty or blank variables', () => {
    expect(envModels({})).toEqual({ live: null, audit: null });
    expect(envModels({ GHOSTLINE_MODEL_LIVE: '', GHOSTLINE_MODEL_AUDIT: '   ' })).toEqual({ live: null, audit: null });
  });

  it('ignores values that are not strings', () => {
    expect(envModels({ GHOSTLINE_MODEL_LIVE: 5, GHOSTLINE_MODEL_AUDIT: true })).toEqual({ live: null, audit: null });
  });

  it('sets each mode on its own', () => {
    expect(envModels({ GHOSTLINE_MODEL_AUDIT: 'model-b' })).toEqual({ live: null, audit: 'model-b' });
  });
});
