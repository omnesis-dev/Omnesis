# Writing tests that hold on a slow runner

A test is flaky when it passes or fails depending on something other than the code it tests: how busy the machine is, which other test ran beside it, what day it is, which operating system runs it. Nearly every flaky test this repository has had to repair falls into one of the classes below. Each entry names what went wrong and what to write instead.

`npm run test-stability:check` (also part of the pre-push hook and of every pull request's checks) scans the test files a branch changes for the first four classes, and fails when a file holds more of one than it does on the base branch. Occurrences that were already there never fail, so a file can be edited without first repairing it. When an added line is right as written, put `// stability-ok: <why>` on it or on the line above. `node scripts/test-stability.mjs --list` prints every occurrence in the tree, for anyone repairing old ones.

## The assumption every flaky test makes

A CI runner can be ten times slower than a developer machine, for seconds at a time, at any await. A test must stay correct if any single step takes five seconds longer than it did locally, and if another copy of the suite runs on the same machine at the same moment.

## Time

**An upper bound on how long something took.** `expect(Date.now() - started).toBeLessThan(2_000)` measures the runner, not the code. Assert what a fast path does differently instead: that a call was not made, that a result came from the cache, that one event preceded another. If the duration itself is the behaviour (a timeout, a backoff, a debounce), drive it with fake timers (`vi.useFakeTimers()`, `vi.advanceTimersByTimeAsync`) or an injected clock, and assert the exact value. Performance is measured by benchmarks, not by unit tests.

**A fixed sleep.** `await delay(150)` hopes the work is done after 150 ms. On a loaded runner it is not, and on a fast one the test wastes the time. Wait for the condition: `await vi.waitFor(() => expect(calls).toHaveLength(1))`, `await expect.poll(() => rows()).toHaveLength(3)`, the E2E helpers that wait for an event (`waitForMessageMatching`, the harness's `waitFor…` methods), or a promise the code under test already exposes. To assert that something does _not_ happen, do not sleep and look: wait for a later event that could only follow it, or advance fake timers past the point where it would have happened.

**A deadline sized for a quiet machine.** A wait needs a timeout so a real hang fails, but the timeout is a ceiling, not an expectation: make it long (tens of seconds for anything that boots a process), poll often, and return the moment the condition holds. A long ceiling costs nothing when the test passes. On timeout, report what the state was, not only that time ran out.

**Today's date.** A fixture built from `new Date()` crosses midnight, a month end, a daylight-saving change or a year end eventually, and a comparison in local time differs by runner time zone. Give the code a fixed instant (`vi.setSystemTime`, an injected `now`) and state the time zone when it matters.

## Shared state

**A fixed path.** `/tmp/omnesis-fixture` is shared by every run on the machine, including a second copy of the same suite. Create a directory per test with `mkdtemp(join(tmpdir(), "omnesis-…-"))`, or a database with `createFreshTestDatabase` on a path carrying a UUID, and remove it in `afterEach`.

**A fixed port, or a port checked and then used.** `listen(17650)` fails when another run holds it. Asking the system for a free port, closing it, and listening on it later fails when something takes it in between. Listen on port 0 and read the assigned port from the server; when a child process must be told its port, let the harness allocate it and retry on a bind failure.

**Process-wide state.** Environment variables, the working directory, module-level singletons, fake timers and mocked globals outlive the test that set them. Restore each in `afterEach` (`vi.unstubAllEnvs`, `vi.useRealTimers`, `vi.restoreAllMocks`), and never rely on another test file having run first or not run at all. A test that spawns a gateway names its mode and its environment explicitly, so it does not inherit the developer's.

**Order.** Rows without an `ORDER BY`, the keys of a map, the results of `Promise.all` over independent work and directory listings have no promised order. Sort before comparing, or compare as sets.

## Teardown

**Work still running when the test ends.** An unawaited promise, an open socket, a timer or a child process that outlives its test fails some later test, or the process at exit, with an error that names the wrong place. Await every `close()`, `stop()` and `kill` (wait for the exit event, not only the signal), and tear down in `afterEach`/`afterAll` so a failed assertion does not skip it. Remove a temporary directory only after whatever writes to it has stopped.

**A request racing a shutdown.** Stop producers before consumers: let in-flight work drain, then close the store it writes to.

## The machine

**Another operating system.** Path separators, case-insensitive file systems, `/tmp` being a symlink on macOS (compare `realpath`s), file locks that Windows holds until a handle closes, signals Windows lacks, and line endings all differ. Use `node:path` and `os.tmpdir()`, and do not parse paths by hand.

**The network.** A test reaches only what it started on loopback. Anything else (a registry, a time server, a public API, a production service) is somebody else's uptime.

**Resource limits.** A test that needs several gigabytes or dozens of processes fails when the runner is shared. Bound what a test spawns, and keep loops over "has more pages" bounded by an explicit count.

## When a test turns out flaky anyway

Reproduce it under load before changing it (run the file in a loop while another suite keeps the machine busy), find which of the classes above it is, and remove the cause. Raising a timeout, adding a retry or a sleep hides it until the runner is slower again. If the product can really end up in two states, that is a product race to report, not a test to loosen.
