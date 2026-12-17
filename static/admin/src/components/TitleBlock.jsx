import React from 'react';
import { Glyph } from './Icons.jsx';
import { Stamp } from './Stamp.jsx';
import { fmtWhen, listKeys } from './ui.jsx';

/*
 * The settings sheet's title block: like the ruled box in the corner of a drawing, it states the
 * regime in force at a glance (scope, review rule, pass bar, model, revision) and, in the bottom-right
 * cell where a drawing is signed, the setup sign-off as a review stamp. It reads the draft, so it
 * updates while you edit, and draws a revision cloud around the cells you changed but haven't saved.
 */
export function TitleBlock({ draft, saved, data, setup, setupError = null, conn }) {
  const differs = (pick) => Boolean(saved) && JSON.stringify(pick(draft)) !== JSON.stringify(pick(saved));
  const e = draft.enforcement;
  const passMin = draft.thresholds.passMinConfidence;
  const modelId = draft.models.live ?? (data.envModels?.live || data.contractModels?.live || data.effectiveModels?.live?.model);
  const modelLabel = data.modelOptions.find((o) => o.id === modelId)?.label || modelId || 'Default model';

  const items = setup?.items || {};
  const checks = [items.apiKey?.ok, items.validator?.ok, items.sampleData?.ok];
  const done = checks.filter((x) => x === true).length;
  const ready = setup && done === checks.length;

  const keyOk = conn.result ? conn.result.keyConfigured : data.apiKeyConfigured;
  const connLine = conn.testing
    ? 'Testing connection'
    : conn.result
      ? conn.result.ok
        ? `Connected, checked ${fmtWhen(conn.result.checkedAt) || 'just now'}`
        : 'Not reachable, see the setup checklist'
      : keyOk
        ? 'Connection not tested yet'
        : 'No API key yet';
  const connTone = conn.testing ? 'pending' : conn.result ? (conn.result.ok ? 'pass' : 'fail') : keyOk ? null : 'fail';

  const cells = [
    {
      id: 'scope',
      label: 'Done gate',
      value: e.allProjects ? 'Every project with the rule' : e.projects.length ? listKeys(e.projects) : 'No projects chosen',
      sub: e.allProjects ? 'Blocks Done until the fix is verified' : e.projects.length ? 'Blocks Done until the fix is verified' : 'Choose at least one project',
      changed: differs((d) => [d.enforcement.allProjects, d.enforcement.allProjects ? [] : d.enforcement.projects]),
    },
    {
      id: 'unsure',
      label: 'When Ghostline isn’t sure',
      value: e.uncertainPolicy === 'allow' ? 'Done allowed' : 'Done blocked',
      sub: e.uncertainPolicy === 'allow' ? 'The fix stays in the review queue' : 'Until a reviewer approves the fix',
      changed: differs((d) => d.enforcement.uncertainPolicy),
    },
    {
      id: 'bar',
      label: 'Passes on its own at',
      value: passMin === '' ? 'Not set' : `${passMin}% certainty`,
      sub: 'Reviewer decisions tune it per project',
      changed: differs((d) => Number(d.thresholds.passMinConfidence)),
    },
    {
      id: 'model',
      label: 'Visual check',
      value: modelLabel,
      sub: connLine,
      tone: connTone,
      changed: differs((d) => d.models.live ?? null),
    },
    {
      id: 'saved',
      label: 'Last saved',
      value: data.settings.updatedAt ? fmtWhen(data.settings.updatedAt) : 'Never',
      sub: data.settings.updatedAt ? 'Applies to new checks within a minute' : 'Ghostline is using its defaults',
    },
  ];

  // The sign-off cell: setup as a review stamp. Signed off when every automatic check passes;
  // otherwise the dashed stamp waits, listing which checks are finished.
  const open = checks.length - done;
  const checkedAt = setup?.checkedAt ? fmtWhen(setup.checkedAt) : null;
  const stamp = setup
    ? {
        tone: ready ? 'pass' : 'pending',
        glyph: ready ? 'pass' : 'idle',
        word: ready ? 'Signed off' : 'Not signed off',
        reason: ready
          ? `${done} of ${checks.length} checks pass. Ready to check fixes.`
          : `${open} check${open === 1 ? '' : 's'} open. Finish the setup checklist.`,
        foot: checkedAt ? `Checked ${checkedAt}` : null,
      }
    : setupError
      ? { tone: 'idle', word: 'Not checked', reason: 'Setup status didn’t load.' }
      : { tone: 'pending', word: 'Checking', reason: 'Reading this site’s setup.' };
  const stampItems = setup
    ? [
        { label: 'API key', ok: items.apiKey?.ok },
        { label: 'Workflow rule', ok: items.validator?.ok },
        { label: 'Photos to check', ok: items.sampleData?.ok },
      ].map((c) => ({ label: c.label, on: c.ok === true, tone: c.ok === true ? 'pass' : c.ok === false ? 'fail' : 'idle' }))
    : null;

  return (
    <dl className="title-block" aria-label="Settings in force">
      {cells.map((c) => (
        <div key={c.id} className={`title-block__cell title-block__cell--${c.id} ${c.changed ? 'is-changed' : ''}`}>
          <dt className="title-block__label">
            {c.label}
            {c.changed && <span className="title-block__changed">Not saved</span>}
          </dt>
          <dd className="title-block__value" data-gl-numeric>
            {c.value}
          </dd>
          <dd className="title-block__sub">
            {c.tone && <Glyph tone={c.tone} />}
            <span>{c.sub}</span>
          </dd>
        </div>
      ))}
      <div className="title-block__cell title-block__cell--signoff">
        <dt className="gl-visually-hidden">Setup</dt>
        <dd>
          <Stamp tone={stamp.tone} glyph={stamp.glyph} word={stamp.word} reason={stamp.reason} items={stampItems} foot={stamp.foot} />
        </dd>
      </div>
    </dl>
  );
}
