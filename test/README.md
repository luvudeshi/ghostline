# Tests

```bash
npm test                                  # everything: unit tests and end-to-end tests against fake Jira, Forge and Claude
npx vitest run test/graph.test.js         # one file
```

`test/integration/` holds the end-to-end tests and their fakes. `test/support/` holds helpers shared by all tests. `test/stubs/` holds stand-ins for packages.

## Time limits on a busy machine

Several agents often run the full suite on one machine at the same time. Every test then runs many times slower, and a test that takes 2 seconds alone can run into a 30 second limit and be reported as a failure, although nothing is wrong with the code. The rules below keep a slow machine from failing a test, without loosening any test in CI.

### What happens on its own

Each test file works out one number when it starts, the **time scale**:

| Where | Time scale |
|---|---|
| CI (`CI` is set) | always 1, whatever else is set |
| `GHOSTLINE_TEST_TIME_SCALE=<n>` is set, outside CI | `n`, from 1 to 8 |
| Anywhere else | the one-minute load average per CPU, plus half again, rounded up, from 1 to 8 |

For example, on a 4-CPU machine: idle gives 1, one test run gives 2, two runs at once give 4, and a load of 20 or more gives 8.

Every time limit is multiplied by it:

- A test or hook that names no timeout gets 30 seconds times the scale (`test/support/setup.js`).
- A timeout written in a test goes through `scaled()`, so it gets the same factor.

In CI the scale is 1 and the variable cannot change it, so every limit there is exactly the number written in the test. To switch the stretching off on your own machine, run `GHOSTLINE_TEST_TIME_SCALE=1 npm test`.

### Rules when you write a test

All helpers come from `test/support/timing.js`.

1. **A timeout goes through `scaled()`.** Write `it('...', async () => { ... }, scaled(60000))`, or `describe('...', { timeout: scaled(30000) }, ...)`. Write the number the test needs on an idle machine.
2. **A speed limit on our own code uses CPU time.** `cpuClock()` starts a clock that counts only the CPU time this test file used, so time spent waiting for a busy CPU does not count. Example: "runs fast enough on 512px images" in `test/ui-shared.register.test.js`.
   ```js
   const cpu = cpuClock();
   const result = register(before, after);
   expect(cpu()).toBeLessThan(900);
   ```
3. **A wall-clock limit that includes waiting goes through `scaled()`.** Example: `expect(Date.now() - t0).toBeLessThan(scaled(10000))` in `test/integration/sampleGate.e2e.test.js`. The same goes for a fixed wait before checking something that finishes in the background.
4. **Code that waits on a timer is tested on a fake clock.** Use `vi.useFakeTimers()` and step to the timer, then read how far the fake clock moved. It is exact and takes no real time. Example: "caps a hanging setObjects call at the remaining budget" in `test/graph.test.js`.
5. **Never compare real elapsed time with a bare number**, as in `expect(Date.now() - t0).toBeLessThan(4000)`. It passes alone and fails on a busy machine.

### If a test still times out

The message gives the limit it ran under, for example `Test timed out in 240000ms`. If that is already 8 times the written number, the machine was more than 8 times slower than idle: run the suite again when it is less busy. If the limit is the written number, the test is missing `scaled()`.
