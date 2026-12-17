import { useImage } from '../hooks/useImage.js';
import { boxToPercent, normalizeBox } from '../lib/geometry.js';
import { Button, Skeleton } from './ui.jsx';
import { ImageIcon } from './Icons.jsx';

/** Max rendered height; width is capped from it so the box keeps the photo's exact aspect ratio. */
const MAX_H = 460;

const STROKE = {
  danger: 'var(--gl-red)',
  success: 'var(--gl-green)',
  warning: 'var(--gl-amber)',
  ghost: 'var(--gl-ghost)',
};

/**
 * A Jira attachment with defect boxes drawn on top. Boxes are in the *analysed* image space (`space`,
 * i.e. PhotoRef.analysedSize); the SVG viewBox uses that space so boxes scale with the rendered image.
 *
 * @param {{attachmentId:string, space?:{width:number,height:number}|null,
 *          boxes?:{box:object, tone?:string, label?:string, dashed?:boolean, labelBelow?:boolean}[], badge?:string, caption?:React.ReactNode,
 *          maxEdge?:number}} props
 */
export function AnnotatedImage({ attachmentId, space, boxes = [], badge, caption, maxEdge = 1024 }) {
  const { image, error, loading, retry } = useImage(attachmentId, maxEdge);
  const sp = space?.width && space?.height ? space : image ? { width: image.width, height: image.height } : null;
  const aspect = image ? image.width / image.height : sp ? sp.width / sp.height : 4 / 3;
  const drawn = sp
    ? boxes
        .map((b) => ({ ...b, n: normalizeBox(b.box, sp.width, sp.height), pct: boxToPercent(b.box, sp) }))
        .filter((b) => b.n && b.pct)
    : [];

  return (
    <figure className="gl-figure">
      {!attachmentId ? (
        <div className="gl-image-missing" style={{ aspectRatio: aspect }}>
          <ImageIcon width={22} height={22} />
          <span>No photo</span>
        </div>
      ) : error ? (
        <div className="gl-image-missing" style={{ aspectRatio: aspect }}>
          <ImageIcon width={22} height={22} />
          <span>{error}</span>
          <Button appearance="subtle" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : loading || !image ? (
        <Skeleton aspect={aspect} label="Loading photo" />
      ) : (
        <div className="gl-annotated" style={{ aspectRatio: aspect, maxWidth: `${Math.round(MAX_H * aspect)}px` }}>
          <img src={image.dataUrl} alt={badge ? `${badge} photo` : 'Photo'} draggable={false} />
          {sp ? (
            <svg
              className="gl-annotated-svg"
              viewBox={`0 0 ${sp.width} ${sp.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {drawn.map((b, i) => (
                <g key={i}>
                  <rect
                    x={b.n.x1}
                    y={b.n.y1}
                    width={b.n.x2 - b.n.x1}
                    height={b.n.y2 - b.n.y1}
                    fill="none"
                    stroke="rgba(0,0,0,0.55)"
                    strokeWidth="5"
                    vectorEffect="non-scaling-stroke"
                    rx="4"
                  />
                  <rect
                    className={b.tone === 'danger' ? 'gl-box-pulse' : undefined}
                    x={b.n.x1}
                    y={b.n.y1}
                    width={b.n.x2 - b.n.x1}
                    height={b.n.y2 - b.n.y1}
                    fill="none"
                    stroke={STROKE[b.tone] || STROKE.warning}
                    strokeWidth="2.5"
                    strokeDasharray={b.dashed ? '6 4' : undefined}
                    vectorEffect="non-scaling-stroke"
                    rx="4"
                  />
                </g>
              ))}
            </svg>
          ) : null}
          {drawn.map((b, i) =>
            b.label ? (
              <span
                key={`l${i}`}
                className={`gl-box-label gl-box-label-${b.tone || 'warning'}`}
                style={{
                  left: `${b.pct.left}%`,
                  ...((b.labelBelow && b.pct.top + b.pct.height < 88) || b.pct.top <= 12
                    ? { top: `${b.pct.top + b.pct.height}%` }
                    : { bottom: `${100 - b.pct.top}%` }),
                }}
              >
                {b.label}
              </span>
            ) : null,
          )}
          {badge ? <span className="gl-badge">{badge}</span> : null}
        </div>
      )}
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}
