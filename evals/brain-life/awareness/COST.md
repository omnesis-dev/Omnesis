# The cost of preparing the opening view

The overview and today's highlights may cite the same page.
Reading its text twice tells us nothing new. A claim might still have
expired, lost a witness or exceeded the space left in one of the two
views. Keep those decisions independent.

## What changed

1. Inspect the optional document columns once per synchronous walk.
   Read source identity with the body. The source still decides which
   statements can support an answer.
2. In one [SQLite snapshot](https://www.sqlite.org/isolation.html),
   share page inputs between the overview and the short highlights.
   Discard them before the next capture. Check original bodies,
   byte allowances, time bounds and proof eligibility independently.
3. Fetch just the header for a page link or a selector. Return the
   claim revision in the same query that establishes its existence.
4. Discover which optional tables are present once per walk.
   Always consult their current rows, including pending removals.

The baseline already reused [compiled statements](https://www.sqlite.org/c3ref/stmt.html).
An execution still incurs the work of actually retrieving the data.
These changes reduce executions and the fields returned. They add no
disk cache, background service or per-user index.

## Measurement

Prepare the 12 checkpoints in each of two invented lives. At each
one, run the production capture twice, with an empty query and with
the authored question. Include suggested original excerpts. Freeze
the resulting 24 databases before comparing versions. Record the
digest of each complete return value, including the proposed evidence,
source revisions and time limits. Check every repetition against its
own digest and compare all 48 pairs across versions.

| Change, cumulative          | All SQL executions | Full page reads by ID | Original body reads | Warm median ms | Warm p95 ms |
| --------------------------- | -----------------: | --------------------: | ------------------: | -------------: | ----------: |
| Starting point              |             39,328 |                 2,424 |               1,032 |    18.04–18.66 | 26.03–28.27 |
| Columns and source identity |             35,152 |                 2,424 |               1,032 |    16.04–16.35 | 22.03–24.75 |
| Page inputs                 |             30,982 |                 1,344 |               1,032 |          15.30 |       21.09 |
| Header and selector         |             30,622 |                   624 |               1,032 |    14.83–16.23 | 20.22–29.23 |
| Table presence              |             25,298 |                   624 |               1,032 |    14.11–14.51 | 19.66–20.90 |

All 48 digests matched at every step. SQL executions fell by 35.7%.
Full page reads here count only single-ID `SELECT *` statements.
The last two versions also made 720 header reads. The opening root
listing and other projections are in the all-statements total.
Document column inspections fell from 3,192 to 48. Original body
reads and permission checks still occur even if an earlier view
used the same source.

Each row shows two runs except the middle row, which shows one.
A separate traced connection counted statements including transaction
control. On a second connection for each view, warm up three times
and record the next ten captures. Percentiles pool those 480 captures
per run. Timing depends on the machine and other work. This measures
the synchronous read and assembly, excluding the worker queue,
network and model. The small fixtures are intentionally repetitive.
Large graphs, different mixes of recent material and concurrent
writes could produce different costs.

```sh
script=evals/brain-life/awareness/arrival-cost.mts
# Use a new, private scratch path for preparation. Reuse the images to measure.
node --import tsx "$script" prepare "$scratch"
node --import tsx "$script" measure "$scratch"
```
