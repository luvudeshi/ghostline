import { describe, it, expect } from 'vitest';
import { errorText } from '../src/resolvers/sampleData.js';

const res = (status, text) => ({ status, text: async () => text });

describe('errorText', () => {
  it('joins Jira error messages and field errors', async () => {
    const body = JSON.stringify({ errorMessages: ['No permission'], errors: { projectKey: 'Key taken', name: 'Name taken' } });
    expect(await errorText(res(400, body))).toBe('No permission; Key taken; Name taken');
  });

  it('skips empty messages', async () => {
    expect(await errorText(res(400, JSON.stringify({ errorMessages: ['', 'Bad'], errors: { a: null } })))).toBe('Bad');
  });

  it('falls back to the raw text for JSON with no messages', async () => {
    expect(await errorText(res(500, '{"errorMessages":[]}'))).toBe('{"errorMessages":[]}');
  });

  it('returns plain text bodies cut to 300 characters', async () => {
    expect(await errorText(res(502, 'Bad gateway'))).toBe('Bad gateway');
    expect(await errorText(res(502, 'x'.repeat(400)))).toBe('x'.repeat(300));
  });

  it('uses the HTTP status when the body is empty', async () => {
    expect(await errorText(res(404, ''))).toBe('HTTP 404');
  });

  it('uses the HTTP status when reading the body fails', async () => {
    const broken = { status: 503, text: async () => { throw new Error('stream closed'); } };
    expect(await errorText(broken)).toBe('HTTP 503');
  });
});
