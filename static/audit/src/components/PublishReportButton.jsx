import React, { useEffect, useRef, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import './PublishReportButton.css';
import { errorText } from './ui.jsx';

const LAST_SPACE_KEY = 'ghostline.publish.space';
const OTHER = '__other__';
const SPACE_KEY_RE = /^~?[A-Za-z0-9_-]{1,255}$/;

/** The browser's IANA time zone, so "today's page" follows the publisher's day, not UTC. */
function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function spaceLabel(s) {
  const kind = s.mine ? ', your personal space' : '';
  const unchecked = s.canCreatePage == null ? ', permission not checked' : '';
  return `${s.name} (${s.key})${kind}${unchecked}`;
}

async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new Error(e?.message || "Couldn't reach Ghostline. Try again in a moment.");
  }
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

function readLastSpace() {
  try {
    return window.localStorage.getItem(LAST_SPACE_KEY) || '';
  } catch {
    return '';
  }
}

function writeLastSpace(key) {
  try {
    window.localStorage.setItem(LAST_SPACE_KEY, key);
  } catch {
    /* storage can be blocked in the iframe; the default space is fine */
  }
}

function openUrl(url, e) {
  if (e) e.preventDefault();
  if (!url) return;
  router.open(url).catch(() => window.open(url, '_blank', 'noopener'));
}

/**
 * Can this install reach Confluence? Asked once per page load (getConfluenceStatus): the app ships
 * Jira-only, so on most sites every Confluence call fails and the button must not be offered.
 */
const statusByProject = new Map();
function confluenceStatus(projectKey) {
  if (!statusByProject.has(projectKey)) {
    statusByProject.set(
      projectKey,
      call('getConfluenceStatus', { projectKey })
        .then((r) => ({ enabled: r?.enabled !== false, canPublish: r?.canPublish !== false }))
        // An older backend without the resolver: keep the previous behaviour (offer the button).
        .catch(() => ({ enabled: true, canPublish: true })),
    );
  }
  return statusByProject.get(projectKey);
}

const NEEDS_ADMIN = 'Publishing needs the Administer Projects permission';

/** "Publish to Confluence" for the current audit: space picker → publish → link to the page. */
export function PublishReportButton({ projectKey, disabled = false, toast }) {
  const [status, setStatus] = useState(null); // null = not known yet
  const [open, setOpen] = useState(false);
  const [spaces, setSpaces] = useState(null); // null = not loaded
  const [choice, setChoice] = useState(''); // a space key, or OTHER
  const [customKey, setCustomKey] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);

  const spaceKey = choice === OTHER ? customKey.trim() : choice;
  const spaceKeyValid = Boolean(spaceKey) && SPACE_KEY_RE.test(spaceKey);
  const selected = choice === OTHER ? null : spaces?.find((s) => s.key === choice) ?? null;

  // Reset when the project or the target space changes: the old link points at another page.
  useEffect(() => {
    setResult(null);
    setError(null);
  }, [projectKey, spaceKey]);

  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    confluenceStatus(projectKey).then((st) => !cancelled && setStatus(st));
    return () => {
      cancelled = true;
    };
  }, [projectKey]);

  // Load spaces the first time the popover opens.
  useEffect(() => {
    if (!open || spaces) return undefined;
    let cancelled = false;
    setLoadError(null);
    call('listConfluenceSpaces', { projectKey })
      .then((r) => {
        if (cancelled) return;
        const list = Array.isArray(r?.spaces) ? r.spaces : [];
        setSpaces(list);
        setTruncated(Boolean(r?.truncated));
        const last = readLastSpace();
        if (list.some((s) => s.key === last)) setChoice(last);
        else if (r?.defaultSpaceKey) setChoice(r.defaultSpaceKey);
        else if (last) {
          setChoice(OTHER);
          setCustomKey(last);
        }
        else setChoice(list.length ? '' : OTHER);
      })
      .catch((e) => !cancelled && (setLoadError(e.message), setSpaces([])));
    return () => {
      cancelled = true;
    };
  }, [open, spaces, projectKey]);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => rootRef.current && !rootRef.current.contains(e.target) && setOpen(false);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!spaceKeyValid) throw new Error('Select a Confluence space to publish into.');
      const r = await call('publishReport', { projectKey, spaceKey, timeZone: browserTimeZone() });
      setResult(r);
      if (r?.spaceKey) writeLastSpace(r.spaceKey);
      toast?.('success', `${r?.created ? 'Published' : 'Updated'} the fix quality report in ${r?.spaceName || r?.spaceKey || 'Confluence'}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const retryLoad = () => {
    setSpaces(null);
    setLoadError(null);
  };

  // Confluence is not connected to this site (or not yet known): offer nothing rather than a dead button.
  if (!status?.enabled) return null;
  const canPublish = status.canPublish;

  return (
    <div className="publish" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled || !canPublish}
        onClick={() => setOpen((o) => !o)}
        title={canPublish ? 'Publish this audit as a Confluence page your ops director can read' : NEEDS_ADMIN}
      >
        <svg className="publish__icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 1.5h6.5L13 5v9.5H3z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M9.5 1.5V5H13M5.5 8.5h5M5.5 11h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        Publish to Confluence
      </button>
      {!canPublish && <span className="muted small publish__why">{NEEDS_ADMIN}.</span>}

      {open && (
        <div className="publish__pop card" role="dialog" aria-label="Publish fix quality report">
          <div className="publish__head">
            <strong>Fix quality report</strong>
            <span className="muted small">A Confluence page with the headline, real fix rate by assignee, work items not fixed and method.</span>
          </div>

          {spaces === null && !loadError && <div className="muted small publish__row">Finding spaces you can write to…</div>}

          {loadError && (
            <div className="publish__msg publish__msg--error" role="alert">
              {errorText(loadError, 'Confluence spaces')}{' '}
              <button type="button" className="btn btn--sm" onClick={retryLoad}>
                Try again
              </button>
            </div>
          )}

          {spaces && !loadError && (
            <label className="publish__row">
              <span className="runbar__label">Space</span>
              <select className="select" value={choice} onChange={(e) => setChoice(e.target.value)} disabled={busy}>
                {!choice && (
                  <option value="" disabled>
                    Select a space…
                  </option>
                )}
                {spaces.map((s) => (
                  <option key={s.id} value={s.key}>
                    {spaceLabel(s)}
                  </option>
                ))}
                <option value={OTHER}>Another space (enter its key)…</option>
              </select>
            </label>
          )}
          {spaces && !loadError && choice === OTHER && (
            <label className="publish__row">
              <span className="runbar__label">Space key</span>
              <input
                className="search publish__key"
                type="text"
                placeholder="For example, OPS"
                value={customKey}
                onChange={(e) => setCustomKey(e.target.value)}
                disabled={busy}
                aria-invalid={Boolean(customKey.trim()) && !spaceKeyValid}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
          )}
          {spaces && spaces.length === 0 && !loadError && (
            <div className="muted small">No spaces you can create pages in were found. Enter a space key if you know one.</div>
          )}
          {spaces && truncated && !loadError && (
            <div className="muted small">Showing the first {spaces.length} spaces. Pick “Another space” to enter any key.</div>
          )}
          {spaceKeyValid && !loadError && (
            <div className="publish__note small" role="note">
              Everyone who can view {selected ? <strong>{selected.name}</strong> : <>space <strong>{spaceKey}</strong></>} will see these
              work item summaries and assignee names, even if they cannot open the Jira project.
            </div>
          )}

          {error && (
            <div className="publish__msg publish__msg--error" role="alert">
              {error}
            </div>
          )}

          {result && (
            <div className="publish__msg publish__msg--ok" aria-live="polite">
              {result.created ? 'Published' : 'Updated'} <em>{result.title}</em>
              {result.url && (
                <>
                  {'. '}
                  <a href={result.url} onClick={(e) => openUrl(result.url, e)}>
                    Open in Confluence
                  </a>
                </>
              )}
            </div>
          )}

          <div className="publish__actions">
            <span className="muted small">Publishing again on the same day updates the page.</span>
            <button type="button" className="btn btn--primary" onClick={publish} disabled={busy || !spaces || !!loadError || !spaceKeyValid}>
              {busy ? 'Publishing' : result ? 'Publish again' : 'Publish'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default PublishReportButton;
