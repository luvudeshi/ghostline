import { Photo } from './Photo.jsx';

/**
 * Back-compat wrapper: a Jira attachment with region marks. New code should use <Photo> directly.
 * `boxes` use the previous tone API (danger/success/warning/ghost) or the new `kind` API.
 */
export function AnnotatedImage({ attachmentId, space, boxes = [], badge, caption, maxEdge = 1024, role, rule, animate }) {
  const r = role || (String(badge || '').toLowerCase() === 'before' ? 'before' : 'after');
  return (
    <Photo
      attachmentId={attachmentId}
      space={space}
      marks={boxes}
      role={r}
      rule={rule}
      caption={caption}
      maxEdge={maxEdge}
      animate={animate}
    />
  );
}
