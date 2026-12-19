import React, { useEffect, useRef, useState } from 'react';
import { Marks } from './Marks.jsx';

// The brackets frame the crack in public/sample/live-02 (read by eye against the two jpgs).
const BEFORE_INSET = { t: 0.35, r: 0.3, b: 0.375, l: 0.3 };
const AFTER_INSET = { t: 0.33, r: 0.3, b: 0.37, l: 0.25 };
const DRAW_DELAY_MS = 300;

/**
 * The guide's hero picture: the live-02 before and after as two prints on a lightbox plate, the unfixed crack
 * marked. The After marks mount already drawing, 300 ms after the after photo has loaded, so they are never on
 * screen before their draw-in; the timer ref keeps a re-render from scheduling it twice and `draw` never goes back
 * to false, so the CSS animation never replays. If after.jpg fails to load, the After marks never appear: there is
 * nothing for them to frame.
 */
export function GuideSpecimen() {
  const [draw, setDraw] = useState(false);
  const imgRef = useRef(null);
  const timer = useRef(null);

  const arm = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => setDraw(true), DRAW_DELAY_MS);
  };
  useEffect(() => {
    // a cached photo can load before React attaches onLoad; `complete` is also true for a broken image, hence naturalWidth
    if (imgRef.current?.complete && imgRef.current.naturalWidth) arm();
    return () => {
      clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  return (
    <figure className="guide-specimen plate" aria-label="A sample repair">
      <div className="guide-specimen__prints">
        <span className="guide-specimen__print guide-specimen__print--before">
          <img src="./sample/live-02/before.jpg" alt="Before: a diagonal crack in a wall beside an asset tag" />
          <Marks kind="brackets" tone="ghost" dashed inset={BEFORE_INSET} />
          <span className="guide-specimen__role">Before</span>
        </span>
        <span className="guide-specimen__print guide-specimen__print--after">
          <img ref={imgRef} onLoad={arm} src="./sample/live-02/after.jpg" alt="After: the same wall, the crack still visible" />
          {draw && <Marks kind="brackets" tone="fail" inset={AFTER_INSET} tag="Still visible" draw />}
          <span className="guide-specimen__role guide-specimen__role--after">After</span>
        </span>
      </div>
      <figcaption className="guide-specimen__caption">
        <strong>&ldquo;Crack filled and painted.&rdquo;</strong>
        <span>The crack is still there. You&rsquo;ll verify this one yourself in step 3.</span>
      </figcaption>
    </figure>
  );
}
