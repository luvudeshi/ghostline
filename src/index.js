// Ghostline handler entry points. Each export name must match a `handler: index.<name>` in manifest.yml.
// Stubs are replaced as the owning issues land (see the project board).
import Resolver from '@forge/resolver';

const panel = new Resolver();
panel.define('ping', () => ({ ok: true }));
export const panelResolver = panel.getDefinitions();

const audit = new Resolver();
audit.define('ping', () => ({ ok: true }));
export const auditResolver = audit.getDefinitions();

export const statusLozenge = async () => ({ status: { type: 'lozenge', value: { label: 'Not verified', type: 'default' } } });
export const doneGate = async () => ({ result: false, errorMessage: 'Ghostline: verification not implemented yet.' });
export const onIssueCreated = async () => {};
export const onIssueUpdated = async () => {};
export const baselineJob = async () => {};
export const verifyJob = async () => {};
export const auditJob = async () => {};
export const rovoActions = async () => 'Ghostline actions are not implemented yet.';
