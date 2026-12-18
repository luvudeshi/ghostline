// The "came back" history comment, one builder for the three announcements Ghostline posts:
//   came-back  a live baseline (jobs/baseline.js) or the post-audit sweep (jobs/recurrenceSweep.js)
//              matched this before photo to the after photo of an earlier work item closed as fixed
//   recycled   this before photo is the same picture as an earlier fix photo (a warning, never linked)
//
// It is an ADF `note` panel, kept apart from the verdict panels (success / error / warning), so
// history never reads as a verdict. Each earlier work item is an inlineCard on <site>/browse/KEY,
// which Jira renders as a smart link (type icon, summary, status lozenge). Without a site URL the
// keys are written as plain text rather than guessed links.
import { resolveBaseUrl } from '../graph/publish.js';

/** Secondary text in Jira comments (the footnote under the links). */
export const HISTORY_SUBTLE = '#626f86';

const COPY = {
  'came-back': {
    title: 'This problem came back.',
    one: 'The before photo matches the after photo of a work item that was closed as fixed.',
    many: 'The before photo matches the after photos of work items that were closed as fixed.',
    footnote: 'Linked as Relates, so the history stays together.',
  },
  recycled: {
    title: 'This before photo was used before.',
    one: 'It is the same picture as the after photo of a work item that was closed as fixed, so it may be an old photo. A reviewer should check it.',
    many: 'It is the same picture as the after photos of work items that were closed as fixed, so it may be an old photo. A reviewer should check it.',
    footnote: null,
  },
};

/** Browsable site URL from /rest/api/3/serverInfo `baseUrl` (cached), else the issue's `self`; null if unknown. Never throws. */
export async function siteBaseUrl(issue) {
  try {
    return (await resolveBaseUrl(issue)) || null;
  } catch {
    return null;
  }
}

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });

/**
 * ADF comment for earlier work items in the history of this one.
 * `linked` false drops the "Linked as Relates" line (a Relates link could not be made), so the
 * comment never claims a link that is not there.
 * @param {{kind?:'came-back'|'recycled', keys:(string|{issueKey:string})[], base?:string|null, linked?:boolean}} args
 */
export function historyComment({ kind = 'came-back', keys = [], base = null, linked = true } = {}) {
  const copy = COPY[kind] ?? COPY['came-back'];
  const list = [...new Set((keys || []).map((k) => (typeof k === 'string' ? k : k?.issueKey)).filter(Boolean).map(String))];
  const site = typeof base === 'string' && /^https:\/\//.test(base) ? base.replace(/\/+$/, '') : null;
  const ref = (k) => (site ? { type: 'inlineCard', attrs: { url: `${site}/browse/${encodeURIComponent(k)}` } } : text(k, [{ type: 'strong' }]));
  const content = [
    para(text(copy.title, [{ type: 'strong' }])),
    para(text(list.length > 1 ? copy.many : copy.one)),
    ...list.map((k) => para(ref(k))),
  ];
  if (copy.footnote && linked) content.push(para(text(copy.footnote, [{ type: 'textColor', attrs: { color: HISTORY_SUBTLE } }])));
  return { type: 'doc', version: 1, content: [{ type: 'panel', attrs: { panelType: 'note' }, content }] };
}
