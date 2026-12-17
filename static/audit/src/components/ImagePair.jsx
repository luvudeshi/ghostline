import React, { useEffect, useState } from 'react';
import { loadImage } from '../lib/api.js';
import { Spinner } from './ui.jsx';

/** Loads one Jira attachment through the getImage resolver (data URL). */
export function useAttachmentImage(attachmentId, maxEdge = 1024) {
  const [state, setState] = useState({ loading: !!attachmentId, data: null, error: null });
  useEffect(() => {
    if (!attachmentId) {
      setState({ loading: false, data: null, error: null });
      return undefined;
    }
    let alive = true;
    setState({ loading: true, data: null, error: null });
    loadImage(attachmentId, maxEdge).then(
      (data) => alive && setState({ loading: false, data, error: null }),
      (error) => alive && setState({ loading: false, data: null, error }),
    );
    return () => {
      alive = false;
    };
  }, [attachmentId, maxEdge]);
  return state;
}

function Frame({ label, tone, img, missingText }) {
  return (
    <figure className={`frame frame--${tone}`}>
      <figcaption className="frame__label">{label}</figcaption>
      <div className="frame__canvas">
        {img.loading && <Spinner label={`Loading ${label.toLowerCase()} photo`} />}
        {!img.loading && img.data && <img src={img.data.dataUrl} alt={`${label} photo`} />}
        {!img.loading && !img.data && <span className="frame__missing">{img.error ? 'Photo could not be loaded' : missingText}</span>}
      </div>
    </figure>
  );
}

/**
 * Before/after viewer with two modes:
 *  - side by side
 *  - ghost: the BEFORE photo laid translucently over the AFTER photo (the same overlay technicians
 *    use when capturing), with an opacity slider, so a reviewer can see whether the defect is gone.
 */
export function ImagePair({ beforeId, afterId, maxEdge = 1024, compact = false }) {
  const before = useAttachmentImage(beforeId, maxEdge);
  const after = useAttachmentImage(afterId, maxEdge);
  const [mode, setMode] = useState('side');
  const [ghost, setGhost] = useState(45);
  const canGhost = !!(before.data && after.data);

  return (
    <div className={`pair ${compact ? 'pair--compact' : ''}`}>
      <div className="pair__toolbar">
        <div className="seg" role="tablist" aria-label="Photo comparison mode">
          <button type="button" role="tab" aria-selected={mode === 'side'} className={`seg__btn ${mode === 'side' ? 'is-on' : ''}`} onClick={() => setMode('side')}>
            Side by side
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ghost'}
            disabled={!canGhost}
            className={`seg__btn ${mode === 'ghost' ? 'is-on' : ''}`}
            onClick={() => setMode('ghost')}
            title={canGhost ? 'Overlay the before photo on the after photo' : 'Needs both photos'}
          >
            Ghost overlay
          </button>
        </div>
        {mode === 'ghost' && canGhost && (
          <label className="pair__slider">
            <span>Before</span>
            <input type="range" min="0" max="100" value={ghost} onChange={(e) => setGhost(Number(e.target.value))} aria-label="Ghost opacity" />
            <span>After</span>
          </label>
        )}
      </div>

      {mode === 'ghost' && canGhost ? (
        <div className="ghost-view">
          <img src={after.data.dataUrl} alt="After photo" className="ghost-view__after" />
          <img src={before.data.dataUrl} alt="" aria-hidden="true" className="ghost-view__before" style={{ opacity: (100 - ghost) / 100 }} />
          <span className="ghost-view__tag">{100 - ghost}% before · {ghost}% after</span>
        </div>
      ) : (
        <div className="pair__grid">
          <Frame label="Before" tone="before" img={before} missingText="No before photo" />
          <Frame label="After" tone="after" img={after} missingText="No after photo" />
        </div>
      )}
    </div>
  );
}

/** Small lazy thumbnail used in cluster/chain cards. */
export function Thumb({ attachmentId, alt }) {
  const img = useAttachmentImage(attachmentId, 240);
  return (
    <span className="thumb">
      {img.data ? <img src={img.data.dataUrl} alt={alt} /> : img.loading ? <Spinner label="Loading thumbnail" /> : <span className="thumb__none" />}
    </span>
  );
}
