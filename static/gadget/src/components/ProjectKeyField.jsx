import React, { useState } from 'react';
import { api } from '../api.js';
import './project-key.css';

/** Shown when the project list was cut at 500: adds a project that is not listed by its key. */
export function ProjectKeyField({ onFound }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const find = async () => {
    const key = value.trim().toUpperCase();
    if (!key || busy) return;
    setBusy(true);
    setError(null);
    try {
      onFound(await api.findProject(key));
      setValue('');
    } catch (e) {
      setError(e?.message || `Project ${key} couldn't be opened.`);
    } finally {
      setBusy(false);
    }
  };

  // Inside the config form: Enter looks the project up, it must not save the form.
  const onKeyDown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    find();
  };

  return (
    <div className="field">
      <label className="field__label" htmlFor="project-key">
        Not in the list? Enter its key
      </label>
      <div className="project-key">
        <input
          id="project-key"
          className="project-key__input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          maxLength={20}
          autoComplete="off"
          aria-describedby={error ? 'project-key-error' : undefined}
        />
        <button type="button" className="btn" onClick={find} disabled={busy || !value.trim()}>
          {busy ? 'Finding' : 'Find project'}
        </button>
      </div>
      {error && (
        <span id="project-key-error" className="field__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
