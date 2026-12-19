import { describe, it, expect } from 'vitest';
import { cameraErrorMessage } from '../static/panel/src/lib/capture.js';

const BLOCKED = 'Camera access is blocked for this page. Allow camera access for this site, or take the photo with your phone’s camera.';
const NONE = 'No camera was found on this device.';
const BUSY = 'The camera is being used by another app.';
const UNSUPPORTED = 'This browser doesn’t allow the live camera here. Take the photo with your phone’s camera, or upload one.';
const OTHER = 'The camera could not be started. Take the photo with your phone’s camera, or upload one.';

describe('cameraErrorMessage (static/panel/src/lib/capture.js)', () => {
  it('explains a blocked camera', () => {
    expect(cameraErrorMessage({ name: 'NotAllowedError' })).toBe(BLOCKED);
    expect(cameraErrorMessage({ name: 'SecurityError' })).toBe(BLOCKED);
  });

  it('explains a missing camera', () => {
    expect(cameraErrorMessage({ name: 'NotFoundError' })).toBe(NONE);
    expect(cameraErrorMessage({ name: 'OverconstrainedError' })).toBe(NONE);
  });

  it('explains a camera in use', () => {
    expect(cameraErrorMessage({ name: 'NotReadableError' })).toBe(BUSY);
    expect(cameraErrorMessage({ name: 'AbortError' })).toBe(BUSY);
  });

  it('explains a browser without live camera support', () => {
    expect(cameraErrorMessage({ name: 'Unsupported' })).toBe(UNSUPPORTED);
    expect(cameraErrorMessage({ name: 'NotSupportedError' })).toBe(UNSUPPORTED);
    expect(cameraErrorMessage(new TypeError('getUserMedia is not a function'))).toBe(UNSUPPORTED);
  });

  it('falls back to a general message for other errors', () => {
    expect(cameraErrorMessage(new Error('boom'))).toBe(OTHER);
    expect(cameraErrorMessage({ name: 'notallowederror' })).toBe(OTHER);
  });

  it('falls back to the general message for null and undefined', () => {
    expect(cameraErrorMessage(null)).toBe(OTHER);
    expect(cameraErrorMessage(undefined)).toBe(OTHER);
  });
});
