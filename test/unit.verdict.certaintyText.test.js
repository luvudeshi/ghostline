import { describe, it, expect } from 'vitest';
import { certaintyText } from '../src/pipeline/verdict.js';

describe('certaintyText', () => {
  it('puts the word first and the percent second', () => {
    expect(certaintyText(81)).toBe('fairly sure, 81%');
  });

  it('says sure at 85 and above', () => {
    expect(certaintyText(85)).toBe('sure, 85%');
    expect(certaintyText(100)).toBe('sure, 100%');
  });

  it('says fairly sure from 60 up to 84', () => {
    expect(certaintyText(60)).toBe('fairly sure, 60%');
    expect(certaintyText(84)).toBe('fairly sure, 84%');
  });

  it('says unsure below 60', () => {
    expect(certaintyText(59)).toBe('unsure, 59%');
    expect(certaintyText(0)).toBe('unsure, 0%');
  });

  it('keeps a fractional value as given and uses it for the word', () => {
    expect(certaintyText(84.9)).toBe('fairly sure, 84.9%');
    expect(certaintyText(59.5)).toBe('unsure, 59.5%');
  });
});
