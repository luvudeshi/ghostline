import React, { useState } from 'react';
import './project-key.css';

/** Shown when the project list was cut at 500: opens a project that is not listed by its key. */
export function ProjectKeyForm({ onOpen }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    const key = value.trim().toUpperCase();
    if (!key || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onOpen(key);
      setValue('');
    } catch (err) {
      setError(err?.message || `Project ${key} couldn't be opened.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="project-key" onSubmit={submit}>
      <label htmlFor="project-key">Not in the list? Enter its key</label>
      <input
        id="project-key"
        className="select project-key__input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={20}
        autoComplete="off"
        aria-describedby={error ? 'project-key-error' : undefined}
      />
      <button type="submit" className="btn btn--subtle" disabled={busy || !value.trim()}>
        {busy ? 'Opening' : 'Open project'}
      </button>
      {error && (
        <span id="project-key-error" className="project-key__error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}
