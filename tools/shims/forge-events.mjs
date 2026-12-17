/** Local in-memory stand-in for @forge/events: Queue#push records events and never runs consumers. */
export const __pushed = [];
let seq = 0;

export class Queue {
  constructor({ key } = {}) { this.key = key; }
  async push(events) {
    const list = Array.isArray(events) ? events : [events];
    for (const e of list) __pushed.push({ queue: this.key, event: e });
    seq += 1;
    return { jobId: `local-job-${seq}` };
  }
  getJob(jobId) {
    return { id: jobId, async getStats() { return { success: 0, inProgress: 0, failed: 0 }; }, async cancel() {} };
  }
}
export class InvocationError extends Error {}
export const InvocationErrorCode = { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' };
export const appEvents = { async publish() { return { type: 'success', failedEvents: [] }; } };
export default { Queue };
