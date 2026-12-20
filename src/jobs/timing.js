/**
 * Per-job timing for `forge logs` (#78): one `[ghostline] <kind>` summary line per job with the
 * queue wait, total time, time per stage and memory. Only ids, timings and verdicts are logged.
 */

/** Milliseconds a job waited in the queue, from its queued job record (null when unknown). */
export function queueWaitMs(jobRecord, startedAt = Date.now()) {
  if (!jobRecord || jobRecord.state !== 'queued' || !jobRecord.at) return null;
  const queuedAt = Date.parse(jobRecord.at);
  if (!Number.isFinite(queuedAt)) return null;
  return Math.max(0, startedAt - queuedAt);
}

/**
 * Times consecutive stages: `mark('compare')` ends the running stage and starts the next one.
 * Repeating the running stage's name is a no-op, so progress callbacks can call it freely.
 */
export function createStageTimer(now = () => Date.now()) {
  const stages = [];
  let current = null;
  const close = (t) => {
    if (current) stages.push([current.name, t - current.start]);
    current = null;
  };
  return {
    mark(name) {
      if (!name || current?.name === name) return;
      const t = now();
      close(t);
      current = { name, start: t };
    },
    /** `name:ms,...` in run order; a stage that ran twice is summed. */
    summary() {
      close(now());
      const sums = new Map();
      for (const [name, ms] of stages) sums.set(name, (sums.get(name) || 0) + ms);
      return [...sums].map(([name, ms]) => `${name}:${ms}`).join(',') || '-';
    },
  };
}

function rssMB() {
  try {
    return Math.round(process.memoryUsage().rss / 1048576);
  } catch {
    return '-';
  }
}

/** The one summary line for a finished job (success or failure). */
export function jobSummaryLine({ kind, issueKey, mode, queueWait, totalMs, stages, verdict, conf }) {
  const c = Number.isFinite(conf) ? Math.round(conf * 100) / 100 : '-';
  return (
    `[ghostline] ${kind} issue=${issueKey} mode=${mode} queueWaitMs=${queueWait ?? '-'} totalMs=${totalMs}` +
    ` stages=${stages || '-'} verdict=${verdict || '-'} conf=${c} rssMB=${rssMB()}`
  );
}
