// Panel: a picked image is drawn onto white before the JPEG encode (lib/capture.js imageToCanvas),
// so transparent PNG areas are not uploaded as black. The server flattens before photos onto white too.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { imageToCanvas } from '../static/panel/src/lib/capture.js';

function fakeDocument() {
  const ops = [];
  const ctx = {
    set fillStyle(v) {
      ops.push(['fillStyle', v]);
    },
    fillRect: (...a) => ops.push(['fillRect', ...a]),
    drawImage: (img, ...a) => ops.push(['drawImage', ...a]),
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  return { ops, canvas, document: { createElement: () => canvas } };
}

afterEach(() => vi.unstubAllGlobals());

describe('imageToCanvas', () => {
  it('fills the canvas white before drawing the image', () => {
    const fake = fakeDocument();
    vi.stubGlobal('document', fake.document);
    const canvas = imageToCanvas({ naturalWidth: 100, naturalHeight: 80 });
    expect(canvas).toBe(fake.canvas);
    expect(fake.ops).toEqual([
      ['fillStyle', '#fff'],
      ['fillRect', 0, 0, 100, 80],
      ['drawImage', 0, 0, 100, 80],
    ]);
  });
});
