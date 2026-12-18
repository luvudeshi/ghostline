import { useEffect, useState } from 'react';
import { deviceOrientation, isPhone, stageMaxHeight } from '../../lib/mobileCapture.js';

function read() {
  if (typeof window === 'undefined') return { phone: false, landscape: false, maxHeight: stageMaxHeight({ phone: false }) };
  const scr = window.screen || {};
  const o = deviceOrientation({
    screenW: scr.width,
    screenH: scr.height,
    orientationType: scr.orientation?.type || null,
    windowOrientation: typeof window.orientation === 'number' ? window.orientation : null,
  });
  // Touch-first: any of the signals (the short-side limit in isPhone keeps touch laptops and tablets out).
  const mq = (q) => Boolean(window.matchMedia?.(q).matches);
  const coarse = mq('(pointer: coarse)') || mq('(any-pointer: coarse)') || (navigator.maxTouchPoints || 0) > 0;
  const phone = isPhone({ coarse, shortSide: o.shortSide });
  return { phone, landscape: phone && o.landscape, maxHeight: stageMaxHeight({ phone, landscape: o.landscape, screenHeight: o.height }) };
}

/**
 * How the phone is held and how tall the camera stage may be. Reads the device screen (the Jira panel
 * iframe's own height follows its content, so viewport units and orientation media queries can't be used),
 * and re-reads on rotation. Some browsers report the new screen size a beat after the event, so it reads
 * again shortly after.
 */
export function useCaptureViewport() {
  const [vp, setVp] = useState(read);
  useEffect(() => {
    let timer = null;
    const update = () => {
      setVp((prev) => {
        const next = read();
        return prev.phone === next.phone && prev.landscape === next.landscape && prev.maxHeight === next.maxHeight ? prev : next;
      });
    };
    const onChange = () => {
      update();
      clearTimeout(timer);
      timer = setTimeout(update, 350);
    };
    const so = window.screen?.orientation;
    so?.addEventListener?.('change', onChange);
    window.addEventListener('orientationchange', onChange);
    window.addEventListener('resize', onChange);
    return () => {
      clearTimeout(timer);
      so?.removeEventListener?.('change', onChange);
      window.removeEventListener('orientationchange', onChange);
      window.removeEventListener('resize', onChange);
    };
  }, []);
  return vp;
}
