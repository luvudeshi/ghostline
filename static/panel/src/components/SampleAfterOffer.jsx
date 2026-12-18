import { Button } from './ui.jsx';
import { ImageIcon } from './Icons.jsx';
import './sample.css';

/**
 * On an open sample work item ("Load sample data") that is waiting for its after photo: let someone trying
 * Ghostline use the after photo that ships with the sample set, so they see a live verdict without a phone.
 */
export function SampleAfterOffer({ onUse, busy }) {
  return (
    <div className="gl-sample-offer">
      <div className="gl-sample-offer-text">
        <p className="gl-sample-offer-title">No phone at hand?</p>
        <p className="gl-subtle">
          This is a sample work item with its after photo ready. Ghostline attaches it, posts the technician&rsquo;s repair note as a
          comment from you and checks the fix, usually in under a minute.
        </p>
      </div>
      <Button appearance="default" icon={<ImageIcon />} loading={busy} onClick={onUse}>
        Use the sample after photo
      </Button>
    </div>
  );
}
