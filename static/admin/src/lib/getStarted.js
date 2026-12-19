/**
 * Get started's main button: the label and the Audit page route come from one condition, so they agree
 * while the setup check is loading and when it fails (both fall back to the fresh-install wording).
 * '?guide=sample' opens the guide with the sample data loader; '?guide=open' opens just the guide.
 */
export function tourAction(setup) {
  const loaded = setup?.items?.sampleData?.ok === true;
  return loaded ? { label: 'Take the tour', path: '/?guide=open' } : { label: 'Load sample data', path: '/?guide=sample' };
}
