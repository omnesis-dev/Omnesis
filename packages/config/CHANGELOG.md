# @omnesis/config

## 0.10.7

### Patch Changes

- @omnesis/platform@0.10.7
  - @omnesis/types@0.10.7

## 0.10.6

### Patch Changes

- @omnesis/platform@0.10.6
  - @omnesis/types@0.10.6

## 0.10.5

### Patch Changes

- @omnesis/platform@0.10.5
  - @omnesis/types@0.10.5

## 0.10.4

### Patch Changes

- @omnesis/platform@0.10.4
  - @omnesis/types@0.10.4

## 0.10.3

### Patch Changes

- @omnesis/platform@0.10.3
  - @omnesis/types@0.10.3

## 0.10.2

### Patch Changes

- @omnesis/platform@0.10.2
  - @omnesis/types@0.10.2

## 0.10.1

### Patch Changes

- @omnesis/platform@0.10.1
  - @omnesis/types@0.10.1

## 0.10.0

### Patch Changes

- @omnesis/platform@0.10.0
  - @omnesis/types@0.10.0

## 0.9.0

### Patch Changes

- @omnesis/platform@0.9.0
  - @omnesis/types@0.9.0

## 0.8.1

### Patch Changes

- @omnesis/platform@0.8.1
  - @omnesis/types@0.8.1

## 0.8.0

### Patch Changes

- Updated dependencies [a4fa7e8]
- Updated dependencies [62de3a7]
- Updated dependencies [f4950f6]
  - @omnesis/platform@0.8.0
  - @omnesis/types@0.8.0

## 0.7.8

### Patch Changes

- @omnesis/types@0.7.8

## 0.7.7

### Patch Changes

- @omnesis/types@0.7.7

## 0.7.6

### Patch Changes

- The gateway now sizes its io, search and cpu worker pools to its memory budget: `gateway.memoryLimitMb`, else a container's memory limit, else the machine's memory. So a gateway with less than 16 GB, including a Docker gateway capped below 16 GB on a bigger host, starts fewer workers and stays responsive. An empty gateway used to reach about 3.5 GiB, and on a small machine without swap it could stall for seconds at a time and take minutes to answer. With a 7 GB budget the pools now start 2, 1 and 1 workers instead of 6, 3 and 2. Budgets of 16 GB or more keep the previous sizes, and an explicit `gateway.ioConcurrency`, `gateway.searchWorker.concurrency` or `gateway.cpuConcurrency` still wins.
- @omnesis/types@0.7.6

## 0.7.5

### Patch Changes

- @omnesis/types@0.7.5

## 0.7.4

### Patch Changes

- @omnesis/types@0.7.4

## 0.7.3

### Patch Changes

- @omnesis/types@0.7.3

## 0.7.2

### Patch Changes

- @omnesis/types@0.7.2

## 0.7.1

### Patch Changes

- @omnesis/types@0.7.1

## 0.7.0

### Patch Changes

- @omnesis/types@0.7.0

## 0.6.0

### Patch Changes

- @omnesis/types@0.6.0

## 0.5.14

### Patch Changes

- @omnesis/types@0.5.14

## 0.5.13

### Patch Changes

- @omnesis/types@0.5.13

## 0.5.12

### Patch Changes

- @omnesis/types@0.5.12

## 0.5.11

### Patch Changes

- @omnesis/types@0.5.11

## 0.5.10

### Patch Changes

- @omnesis/types@0.5.10

## 0.5.9

### Patch Changes

- @omnesis/types@0.5.9

## 0.5.8

### Patch Changes

- @omnesis/types@0.5.8

## 0.5.7

### Patch Changes

- @omnesis/types@0.5.7

## 0.5.6

### Patch Changes

- @omnesis/types@0.5.6

## 0.5.5

### Patch Changes

- @omnesis/types@0.5.5

## 0.5.4

### Patch Changes

- @omnesis/types@0.5.4

## 0.5.3

### Patch Changes

- @omnesis/types@0.5.3

## 0.5.2

### Patch Changes

- @omnesis/types@0.5.2

## 0.5.1

### Patch Changes

- @omnesis/types@0.5.1

## 0.5.0

### Patch Changes

- @omnesis/types@0.5.0

## 0.4.23

## 0.4.22

## 0.4.21

## 0.4.20

## 0.4.19

## 0.4.18

## 0.4.17

## 0.4.16

## 0.4.15

## 0.4.14

## 0.4.13

## 0.4.12

## 0.4.11

## 0.4.10

## 0.4.9

## 0.4.8

## 0.4.7

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

## 0.4.2

## 0.4.1

## 0.4.0

### Minor Changes

- 56a13a5: Replace legacy external-agent MCP access with one OAuth-protected HTTP resource backed by principals, revisioned grants, independently revocable credentials, Portal approval, and managed OpenClaw and Hermes enrollment. Grants can independently authorize Direct and Answer over all sources, an explicit source-instance allowlist, or a denylist whose future-source behavior is shown before approval. Answer grants select a reusable named privacy-policy family with immutable edit, fork, template, and restore history, or explicitly opt into unreviewed release. Existing grants remain editable without reauthorizing the client, and code-gated authorization requests can be reviewed from a paired iPhone after a private notification.

## 0.3.0
