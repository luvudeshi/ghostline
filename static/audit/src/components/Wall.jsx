import React, { useCallback, useEffect, useId, useState } from "react";
import { BluelinePrint, useAttachmentImage } from "./ImagePair.jsx";
import { Marks } from "./Marks.jsx";
import { ClockIcon, LoopIcon, StackIcon, VerdictGlyph } from "./Icons.jsx";
import { agoWords, findingTag, verdictWord } from "./copy.js";
import { coverFrame, tileRegion } from "../lib/regions.js";
import { WALL_MAX_COLS, wallColumns } from "../lib/wallLayout.js";

const TILE_EDGE = 360;
const ANIMATED = 12;
// The bottom band stays clear so the tag can hang below the region without covering a burned-in timestamp.
const TILE_INSET = { t: 0.12, r: 0.12, b: 0.38, l: 0.12 };
const TILE_RATIO = 4 / 3;
/** Long enough for the last of the first 12 tiles to light, its brackets to draw and its tag to land. */
const LIGHTS_ON_MS = 1500;
/** The lights wait for the first prints to arrive (image loads are capped at 4 at a time), but never longer. */
const LIGHTS_WAIT_MS = 4000;

/** The reason glyph inside a wall tag, so a row of tags reads as evidence rather than repetition (v2 2.2). */
function findingGlyph(item) {
  const hard = item.flags.find((f) => f.hard);
  if (hard) {
    if (/reused|identical|similar/.test(hard.code))
      return <StackIcon size={12} />;
    if (/captured_before/.test(hard.code)) return <ClockIcon size={12} />;
    return null;
  }
  if (item.recurrenceOf?.length) return <LoopIcon size={12} />;
  return null;
}

/**
 * The hero of the audit: a wall of after photos where the problem is still there, each redlined, laid on the
 * lightbox plate (Blueline v2 4b). On the first render of a finished audit the lights come on: the first 12 tiles
 * switch on in sequence while their redline brackets draw. The plate stays dark until those prints have arrived
 * (or LIGHTS_WAIT_MS passes), so the moment plays on photos, not on empty frames. After that the wall renders lit,
 * so showing the tab again does not replay it.
 * On hover or focus a tile cross-fades the before photo in as a blueline tracing, so you see the problem was
 * always there. Under each print, one line quotes what the technician wrote when closing it. Clicking opens the
 * evidence below the wall.
 */
export function FindingWall({
  items,
  openKey,
  onOpen,
  draw = false,
  limit = 16,
  id,
}) {
  const [all, setAll] = useState(false);
  const [lit, setLit] = useState(!draw);
  // If `draw` turns on while the wall is mounted (another project's unseen finished audit), the moment plays then.
  // A run watched live never turns it on: AuditTab counts it as drawn, so its lit tiles don't blink off at the end.
  const [wasDraw, setWasDraw] = useState(draw);
  const [settled, setSettled] = useState(() => new Set());
  const [ready, setReady] = useState(false);
  if (draw !== wasDraw) {
    setWasDraw(draw);
    if (draw) {
      setLit(false);
      setReady(false);
    }
  }
  const playing = draw && !lit;
  const visible = all ? items : items.slice(0, limit);
  // More than one row: even rows (7 as 4 + 3, 10 as 5 + 5), so no tile sits alone on an empty plate.
  const balanced = visible.length > WALL_MAX_COLS;
  const waitFor = Math.min(ANIMATED, visible.length);
  const onSettled = useCallback(
    (key) => setSettled((cur) => (cur.has(key) ? cur : new Set(cur).add(key))),
    [],
  );
  useEffect(() => {
    if (playing && !ready && settled.size >= waitFor) setReady(true);
  }, [playing, ready, settled, waitFor]);
  useEffect(() => {
    if (!playing || ready) return undefined;
    const t = setTimeout(() => setReady(true), LIGHTS_WAIT_MS);
    return () => clearTimeout(t);
  }, [playing, ready]);
  useEffect(() => {
    if (!playing || !ready) return undefined;
    const t = setTimeout(() => setLit(true), LIGHTS_ON_MS);
    return () => clearTimeout(t);
  }, [playing, ready]);
  const phase = (i) =>
    !playing || i >= ANIMATED ? null : ready ? "light" : "dark";
  return (
    <div className={`wall-wrap plate ${playing ? "is-lighting" : ""}`} id={id}>
      <p className="plate__caption">Most certain first</p>
      <ul
        className={`wall ${balanced ? "wall--balanced" : ""}`}
        style={balanced ? { "--wall-cols": wallColumns(visible.length) } : undefined}
        aria-label="Work items closed as Done that still show the problem"
      >
        {visible.map((it, i) => (
          <li key={it.issueKey} className="wall__cell">
            <Tile
              item={it}
              open={openKey === it.issueKey}
              onOpen={onOpen}
              phase={phase(i)}
              index={i}
              onSettled={playing ? onSettled : null}
            />
          </li>
        ))}
      </ul>
      {items.length > visible.length && (
        <button
          type="button"
          className="plate__more"
          onClick={() => setAll(true)}
        >
          Show all {items.length}
        </button>
      )}
    </div>
  );
}

function Tile({ item, open, onOpen, phase, index, onSettled }) {
  const after = useAttachmentImage(item.afterId, TILE_EDGE);
  const draw = phase === "light";
  const settled = !item.afterId || !!after.data || !!after.error;
  useEffect(() => {
    if (settled) onSettled?.(item.issueKey);
  }, [settled, onSettled, item.issueKey]);
  const [wantBefore, setWantBefore] = useState(false);
  const before = useAttachmentImage(
    wantBefore ? item.beforeId : null,
    TILE_EDGE,
  );
  const prefetch = () => !wantBefore && item.beforeId && setWantBefore(true);
  const tone = item.verdict === "uncertain" ? "uncertain" : "fail";
  // With a region box the tile is cropped around it (object-position) and the brackets sit on it; without one the
  // brackets frame the photo itself ("this photo"), as before.
  const region = tileRegion(item);
  const imgRatio =
    after.data?.width && after.data?.height
      ? after.data.width / after.data.height
      : region?.ratio;
  const frame = region ? coverFrame(region.frac, imgRatio, TILE_RATIO) : null;
  const photoStyle = frame
    ? { objectPosition: frame.objectPosition }
    : undefined;
  const closed = agoWords(item.resolvedAt);
  // The button's accessible name is its visible caption (axe label-content-name-mismatch, #41); the
  // longer sentence a screen reader needs rides along as the description.
  const descId = useId();
  const description = `${item.summary || "work item"}. ${verdictWord(item.verdict, item.override)}${closed ? `, closed as Done ${closed}` : ""}. Show evidence`;

  return (
    <>
      <button
        type="button"
        className={`tile ${open ? "is-open" : ""} ${phase ? `tile--${phase}` : ""}`}
        style={draw ? { "--tile-i": index } : undefined}
        aria-expanded={open}
        aria-describedby={descId}
        onClick={() => onOpen(item)}
        onPointerEnter={prefetch}
        onFocus={prefetch}
      >
        <span className="tile__photo">
          {after.data ? (
            <img
              src={after.data.dataUrl}
              alt=""
              draggable="false"
              style={photoStyle}
            />
          ) : (
            <span className="tile__state">
              {after.loading ? (
                <VerdictGlyph verdict="pending" />
              ) : (
                "No after photo"
              )}
            </span>
          )}
          {before.data && (
            <BluelinePrint
              src={before.data.dataUrl}
              fit="cover"
              position={frame?.objectPosition}
              className="tile__ghost"
            />
          )}
          {after.data && (
            <Marks
              kind={tone === "fail" ? "brackets" : "cloud"}
              tone={tone}
              inset={frame ? frame.inset : TILE_INSET}
              draw={draw}
              index={index}
              tag={findingTag(item)}
              tagGlyph={findingGlyph(item)}
            />
          )}
          <span className="tile__hint" aria-hidden="true">
            Before
          </span>
        </span>
        <span className="tile__caption">
          <span className="tile__key">{item.issueKey}</span>
          {item.claim && (
            <span className="tile__claim" title={`\u201c${item.claim}\u201d`}>
              &ldquo;{item.claim}&rdquo;
            </span>
          )}
          <span className="tile__who">
            {closed ? `Done ${closed}, ${item.assignee}` : item.assignee}
          </span>
        </span>
      </button>
      <span id={descId} className="gl-visually-hidden">
        {description}
      </span>
    </>
  );
}

/** Placeholder wall for the never-run and running states: dashed blueline brackets on the unlit plate. */
export function GhostWall({ count = 8 }) {
  return (
    <ul className="wall wall--ghost plate" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="wall__cell">
          <span className="tile tile--ghost">
            <span className="tile__photo">
              <Marks
                kind="brackets"
                tone="ghost"
                dashed
                inset={{ t: 0.16, r: 0.16, b: 0.16, l: 0.16 }}
              />
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
