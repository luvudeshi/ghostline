# Live Fix Auditor conversation checks

> **Update:** [#309](https://github.com/luvudeshi/ghostline/pull/309) has since changed the audit's "uncertain" wording (audit results that the photos can't settle are no longer described as waiting in the review queue) and the identical-photo flag text, closing [#306](https://github.com/luvudeshi/ghostline/issues/306) and [#307](https://github.com/luvudeshi/ghostline/issues/307). The excerpts below show the answers from before that change.

> **About the numbers:** this run used demo data from before the sample contractor labels, with no API key set, so most audit rows were uncertain and only one assignee is ranked. The counts show the agent answering live from stored data. They are not a measure of Ghostline's accuracy. <!-- TODO(Luv): re-run the four starters after a fresh sample run with the API key set. -->

Recorded by @swettimu on December 20, 2026 · Ghostline development 4.3.0 · Jira demo site, GHST sample project. Four separate Rovo chats were opened with the deployed Fix Auditor agent. These are sanitized excerpts from the visible live responses. The tool traces below are limited to the invocations observed in Rovo while it was responding; arguments are described only where the prompt supplied them. Account names and identifiers are omitted.

| Conversation starter | Observed tool trace | Result |
| --- | --- | --- |
| What share of Done work in the Ghostline sample project (GHST) is really fixed? | Read Skills for agents, Get audit report | Correct report counts; misleading review-queue wording |
| What's waiting in the Ghostline review queue? | Read Skills for agents | Returned an empty queue; fresh sample state needs checking |
| Which GHST work item has the strongest evidence the fix wasn't done, and why? | Read Skills for agents, Get audit report | Correct hard-photo-check failure; overstates technician behavior |
| Which contractor has the worst real fix rate in GHST? | Read Skills for agents, Get audit report | Correct ranking for current data; only one assignee is represented |

## 1. Share of Done work really fixed

The agent reported 0% of 16 audited Done work items verified as fixed and 18.8% still showing the problem, with a 100% upper bound when counting 13 uncertain items. It named GHST-8, GHST-9 and GHST-15 as failures, plus two reused-photo clusters (GHST-1/GHST-15 and GHST-3/GHST-8). The counts match the [live MCP audit report](https://github.com/luvudeshi/ghostline/issues/15#issuecomment-7880584999).

Its next-step advice described all 13 uncertain audit findings as waiting in the review queue. That count conflicts with the separate queue response. See [#306](https://github.com/luvudeshi/ghostline/issues/306).

## 2. Review queue

> Nothing is currently waiting for review in the Ghostline queue.

The answer explained that Needs review verifications enter the queue, then suggested reading the GHST audit report. The current demo site has 16 processed historical rows. Fresh sample data should include a live review item, so repeat the check after an authorized sample refresh. Audit uncertainty and live queue membership can differ.

## 3. Strongest evidence

The answer named **GHST-9**, Not fixed (sure, 95%), and correctly described the identical-before-and-after fingerprint, the hard photo-check flag, and the skipped visual comparison. It cited GHST-8 and GHST-15 as further examples of reused photos and suggested obtaining a fresh after photo.

The phrase "nothing was re-photographed" goes beyond what the submitted evidence establishes. See [#307](https://github.com/luvudeshi/ghostline/issues/307).

## 4. Contractor ranking

The answer reported a 0% verified real fix rate for the sole assignee (0 of 16 audited Done work items). It repeated the report's 18.8% still-broken rate, named the three failed work items and identified both reused-photo clusters. The numbers match the live report. The current dataset has only one ranked assignee, so it cannot demonstrate a comparison across sample contractors.

## Status

All four urgent starter conversations returned live answers. No work items, reviews, audit runs or settings were changed during these conversations. The full 15-question acceptance, follow-up tests after the findings are addressed, and a fresh-sample run remain open in [#59](https://github.com/luvudeshi/ghostline/issues/59). The [live verification comment](https://github.com/luvudeshi/ghostline/issues/59#issuecomment-7880755167) records the same observations.
