// @vitest-environment jsdom
// The result card stays closed when the removed after photo comes back (VerdictCard resets showEvidence,
// it doesn't only mask it while afterGone). Rendered for real: react-dom from the panel app, so the
// component and the renderer share one React.
import { describe, it, expect, afterEach } from 'vitest';
import React, { act } from '../static/panel/node_modules/react/index.js';
import { createRoot } from '../static/panel/node_modules/react-dom/client.js';
import { VerdictCard } from '../static/panel/src/components/VerdictCard.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = {
  status: 'pass',
  verdict: { verdict: 'pass', after: { attachmentId: '2' }, evidenceAttachmentId: '9', reasons: [], flags: [] },
  baseline: { before: { attachmentId: '1' } },
};
const present = { before: { id: '1' }, after: { id: '2' } };
const removed = { before: { id: '1' }, after: null };

let root;
let host;
afterEach(() => act(() => root?.unmount()));

const show = (photos) => act(() => root.render(React.createElement(VerdictCard, { state, photos, onCloseVerified: () => {}, onRecapture: () => {}, onRerun: () => {} })));
const toggle = () => [...host.querySelectorAll('button')].find((b) => /result card/.test(b.textContent));

describe('VerdictCard: result card and a removed after photo', () => {
  it('stays closed when the after photo goes and comes back', async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await show(present);
    await act(() => toggle().click());
    expect(toggle().textContent).toBe('Hide result card');

    await show(removed);
    expect(toggle()).toBeUndefined();

    await show(present);
    expect(toggle().textContent).toBe('Show result card');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.gl-evidence')).toBeNull();
  });
});
