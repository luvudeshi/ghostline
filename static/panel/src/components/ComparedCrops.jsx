import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { CloseUp } from './Photo.jsx';

/** A stored crop shown whole, with an optional box given in fractions (0..1) of the crop. */
function wholeCrop(img, frac) {
  const w = img.width;
  const h = img.height;
  const box = frac ? { x1: frac.x1 * w, y1: frac.y1 * h, x2: frac.x2 * w, y2: frac.y2 * h } : null;
  return { x: 0, y: 0, w, h, box };
}

/**
 * "What Ghostline compared": the exact close-ups the model judged (stored by the verify job), with the
 * reported defect on the before crop and, on a fail, what is still wrong on the after crop.
 * While loading, or when none are stored (older verdicts, a different place), renders `children`.
 */
export function ComparedCrops({ afterId, verdictKey, vstate, children }) {
  const [crops, setCrops] = useState(null);
  useEffect(() => {
    let alive = true;
    setCrops(null);
    if (!afterId) return undefined;
    api
      .getCrops(afterId)
      .then((res) => alive && setCrops(res?.crops?.before?.dataUrl && res?.crops?.after?.dataUrl ? res.crops : null))
      .catch(() => alive && setCrops(null));
    return () => {
      alive = false;
    };
  }, [afterId, verdictKey]);

  if (!crops) return children ?? null;
  const before = wholeCrop(crops.before, crops.reportedBox);
  const after = wholeCrop(crops.after, crops.remainingDefectBox);
  return (
    <figure className="gl-closeups gl-compared">
      <div className="gl-closeup-pair">
        <CloseUp
          image={crops.before}
          crop={before}
          role="before"
          mark={before.box ? { kind: 'reported' } : null}
          alt="The before close-up Ghostline compared"
        />
        <CloseUp
          image={crops.after}
          crop={after}
          role="after"
          rule={vstate}
          mark={after.box ? { kind: 'fail' } : null}
          alt={after.box ? 'The after close-up Ghostline compared, with what is still wrong marked' : 'The after close-up Ghostline compared'}
        />
      </div>
      <figcaption className="gl-caption">
        Close-up of the reported area, as Ghostline compared it
        {after.box ? ', with what is still wrong marked' : ''}
      </figcaption>
    </figure>
  );
}
