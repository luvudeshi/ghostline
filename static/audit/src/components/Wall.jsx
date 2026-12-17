import React, { useState } from 'react';
import { BluelinePrint, useAttachmentImage } from './ImagePair.jsx';
import { Marks } from './Marks.jsx';
import { VerdictGlyph } from './Icons.jsx';
import { findingTag, verdictWord } from './copy.js';

const TILE_EDGE = 360;
const ANIMATED = 12;
const TILE_INSET = { t: 0.12, r: 0.12, b: 0.34, l: 0.12 };

/**
 * The hero of the audit: a wall of after photos where the problem is still there, each redlined.
 * On hover or focus a tile cross-fades the before photo in as a blueline tracing, so you see the problem was
 * always there. Clicking opens the evidence below the wall.
 */
export function FindingWall({ items, openKey, onOpen, draw = false, limit = 16, id }) {
  const [all, setAll] = useState(false);
  const visible = all ? items : items.slice(0, limit);
  return (
    <div className="wall-wrap" id={id}>
      <ul className="wall" aria-label="Work items closed as Done that still show the problem">
        {visible.map((it, i) => (
          <li key={it.issueKey} className="wall__cell">
            <Tile item={it} open={openKey === it.issueKey} onOpen={onOpen} draw={draw && i < ANIMATED} index={i} />
          </li>
        ))}
      </ul>
      {items.length > visible.length && (
        <button type="button" className="btn btn--subtle wall__more" onClick={() => setAll(true)}>
          Show all {items.length}
        </button>
      )}
    </div>
  );
}

function Tile({ item, open, onOpen, draw, index }) {
  const after = useAttachmentImage(item.afterId, TILE_EDGE);
  const [wantBefore, setWantBefore] = useState(false);
  const before = useAttachmentImage(wantBefore ? item.beforeId : null, TILE_EDGE);
  const prefetch = () => !wantBefore && item.beforeId && setWantBefore(true);
  const tone = item.verdict === 'uncertain' ? 'uncertain' : 'fail';

  return (
    <button
      type="button"
      className={`tile ${open ? 'is-open' : ''}`}
      aria-expanded={open}
      aria-label={`${item.issueKey}, ${item.summary || 'work item'}. ${verdictWord(item.verdict, item.override)}. Show evidence`}
      onClick={() => onOpen(item)}
      onPointerEnter={prefetch}
      onFocus={prefetch}
    >
      <span className="tile__photo">
        {after.data ? (
          <img src={after.data.dataUrl} alt="" draggable="false" />
        ) : (
          <span className="tile__state">{after.loading ? <VerdictGlyph verdict="pending" /> : 'No after photo'}</span>
        )}
        {before.data && <BluelinePrint src={before.data.dataUrl} fit="cover" className="tile__ghost" />}
        {after.data && <Marks kind={tone === 'fail' ? 'brackets' : 'cloud'} tone={tone} inset={TILE_INSET} draw={draw} delay={index * 45} tag={findingTag(item)} />}
        <span className="tile__hint" aria-hidden="true">
          Before
        </span>
      </span>
      <span className="tile__caption">
        <span className="tile__key">{item.issueKey}</span>
        <span className="tile__who">{item.assignee}</span>
      </span>
    </button>
  );
}

/** Placeholder wall for the never-run and running states: dashed blueline brackets where findings will appear. */
export function GhostWall({ count = 8 }) {
  return (
    <ul className="wall wall--ghost" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="wall__cell">
          <span className="tile tile--ghost">
            <span className="tile__photo">
              <Marks kind="brackets" tone="ghost" dashed inset={{ t: 0.16, r: 0.16, b: 0.16, l: 0.16 }} />
            </span>
            <span className="tile__caption">
              <span className="tile__bar" />
              <span className="tile__bar tile__bar--short" />
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
