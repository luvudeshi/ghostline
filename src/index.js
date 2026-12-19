// Ghostline handler entry points. Each export name must match a `handler: index.<name>` in manifest.yml.
//
//   panelResolver   jira:issuePanel / jira:issueContext Custom UI resolver   (src/resolvers/panel.js)
//   auditResolver   jira:globalPage Custom UI resolver                       (src/resolvers/audit.js)
//   gadgetResolver  jira:dashboardGadget Custom UI resolver                  (src/resolvers/gadget.js)
//   statusLozenge   jira:issueContext dynamicProperties                      (src/validator/doneGate.js)
//   doneGate        jira:workflowValidator                                   (src/validator/doneGate.js)
//   onIssueCreated  trigger avi:jira:created:issue / created:attachment      (src/triggers/issueCreated.js)
//   onIssueUpdated  trigger avi:jira:updated:issue                           (src/triggers/issueUpdated.js)
//   onIssueDeleted  trigger avi:jira:deleted:issue                           (src/triggers/issueDeleted.js)
//   personalDataReport  scheduledTrigger, weekly                             (src/privacy/personalData.js)
//   baselineJob     consumer ghostline-baseline                              (src/jobs/baseline.js)
//   verifyJob       consumer ghostline-verify                                (src/jobs/verify.js)
//   auditJob        consumer ghostline-audit                                 (src/jobs/audit.js)
//   rovoActions     Rovo actions / MCP tools                                 (src/rovo/actions.js)
// (Explicit `export const` form so scripts/check-manifest.mjs can verify every handler textually.)
import { panelResolver as panelResolverImpl } from './resolvers/panel.js';
// Adds sampleUseAfterPhoto ("Use the sample after photo" on open sample work items) to the panel resolver.
import './resolvers/panelSample.js';
// Adds getRepairHistory (the repair history of a spot that came back) to the panel resolver.
import './resolvers/panelHistory.js';
// Adds getRootCause and openRootCause (one linked root-cause work item for a spot that keeps coming back).
import './resolvers/panelRootCause.js';
import { auditResolver as auditResolverImpl } from './resolvers/audit.js';
import { gadgetResolver as gadgetResolverImpl } from './resolvers/gadget.js';
import { adminResolver as adminResolverImpl } from './resolvers/admin.js';
import { rovoActions as rovoActionsImpl } from './rovo/actions.js';
import { auditJob as auditJobImpl } from './jobs/audit.js';
import { doneGate as doneGateImpl, statusLozenge as statusLozengeImpl } from './validator/doneGate.js';
import { onIssueCreated as onIssueCreatedImpl } from './triggers/issueCreated.js';
import { onIssueUpdated as onIssueUpdatedImpl } from './triggers/issueUpdated.js';
import { onIssueDeleted as onIssueDeletedImpl } from './triggers/issueDeleted.js';
import { personalDataReport as personalDataReportImpl } from './privacy/personalData.js';
import { baselineJob as baselineJobImpl } from './jobs/baseline.js';
import { verifyJob as verifyJobImpl } from './jobs/verify.js';
import { onConnectionChange as twgConnectionChangeImpl } from './graph/connector.js';

export const panelResolver = panelResolverImpl;
export const auditResolver = auditResolverImpl;
export const gadgetResolver = gadgetResolverImpl;
// jira:adminPage "Ghostline settings" Custom UI resolver                (src/resolvers/admin.js)
export const adminResolver = adminResolverImpl;
export const statusLozenge = statusLozengeImpl;
export const doneGate = doneGateImpl;
export const onIssueCreated = onIssueCreatedImpl;
export const onIssueUpdated = onIssueUpdatedImpl;
export const onIssueDeleted = onIssueDeletedImpl;
export const personalDataReport = personalDataReportImpl;
export const baselineJob = baselineJobImpl;
export const verifyJob = verifyJobImpl;
export const auditJob = auditJobImpl;
export const rovoActions = rovoActionsImpl;
// graph:connector onConnectionChange (Teamwork Graph proof-of-fix evidence)  (src/graph/connector.js)
export const twgConnectionChange = twgConnectionChangeImpl;
