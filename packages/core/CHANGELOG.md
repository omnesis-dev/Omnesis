# @omnesis/core

## 0.10.7

### Patch Changes

- @omnesis/config@0.10.7
  - @omnesis/platform@0.10.7
  - @omnesis/source-sdk@0.10.7
  - @omnesis/types@0.10.7

## 0.10.6

### Patch Changes

- @omnesis/config@0.10.6
  - @omnesis/platform@0.10.6
  - @omnesis/source-sdk@0.10.6
  - @omnesis/types@0.10.6

## 0.10.5

### Patch Changes

- @omnesis/config@0.10.5
  - @omnesis/platform@0.10.5
  - @omnesis/source-sdk@0.10.5
  - @omnesis/types@0.10.5

## 0.10.4

### Patch Changes

- @omnesis/config@0.10.4
  - @omnesis/platform@0.10.4
  - @omnesis/source-sdk@0.10.4
  - @omnesis/types@0.10.4

## 0.10.3

### Patch Changes

- @omnesis/config@0.10.3
  - @omnesis/platform@0.10.3
  - @omnesis/source-sdk@0.10.3
  - @omnesis/types@0.10.3

## 0.10.2

### Patch Changes

- @omnesis/config@0.10.2
  - @omnesis/platform@0.10.2
  - @omnesis/source-sdk@0.10.2
  - @omnesis/types@0.10.2

## 0.10.1

### Patch Changes

- @omnesis/config@0.10.1
  - @omnesis/platform@0.10.1
  - @omnesis/source-sdk@0.10.1
  - @omnesis/types@0.10.1

## 0.10.0

### Patch Changes

- @omnesis/config@0.10.0
  - @omnesis/platform@0.10.0
  - @omnesis/source-sdk@0.10.0
  - @omnesis/types@0.10.0

## 0.9.0

### Patch Changes

- f407e83: Require Node 24.22.1 or newer within Node 24, or Node 26.12.1 or newer, matching mandatory confidential-inference dependencies. Installation preflight also refuses an unsupported Node when npm engine checks are disabled. The installer selects a supported Node before updating; source and package update preflights refuse unsupported targets before changing packages, the checkout, or services. Managed service runtimes are checked alongside the interactive runtime where their selection can be read. Application startup refuses unsupported Node before loading configuration, so older package updaters cannot silently restart an unqualified target. Upgrade Node in both your terminal and service runtime selections before using an older updater.
- @omnesis/config@0.9.0
  - @omnesis/platform@0.9.0
  - @omnesis/source-sdk@0.9.0
  - @omnesis/types@0.9.0

## 0.8.1

### Patch Changes

- @omnesis/config@0.8.1
  - @omnesis/platform@0.8.1
  - @omnesis/source-sdk@0.8.1
  - @omnesis/types@0.8.1

## 0.8.0

### Patch Changes

- Updated dependencies [884a6de]
- Updated dependencies [ece9a88]
- Updated dependencies [a4fa7e8]
- Updated dependencies [62de3a7]
- Updated dependencies [f4950f6]
  - @omnesis/source-sdk@0.8.0
  - @omnesis/platform@0.8.0
  - @omnesis/config@0.8.0
  - @omnesis/types@0.8.0

## 0.7.8

### Patch Changes

- @omnesis/config@0.7.8
  - @omnesis/source-sdk@0.7.8
  - @omnesis/types@0.7.8

## 0.7.7

### Patch Changes

- 55df1c9: Each of the gateway's worker threads starts with less loaded. The date recognizer, the language detector, the phone-number metadata, the HTML converter, the mDNS browser and the Anthropic SDK now load the first time a thread uses them, not with every worker. On an empty install an io worker holds about 120 MB instead of 220 MB and a cpu worker about 60 MB instead of 165 MB. A gateway on a 7 GB machine starts with about 600 MB less resident.
- @omnesis/config@0.7.7
  - @omnesis/source-sdk@0.7.7
  - @omnesis/types@0.7.7

## 0.7.6

### Patch Changes

- e0f83b3: Docker installs read more cleanly and report the host correctly.

  - `omnesis update` reports its pre-update backup as one line, even when it runs without a terminal. Before, a run without a terminal printed the backup's JSON report in the middle of the update.
  - Re-running the installer removes an old updater image that the last update kept because it was still running.
  - `omnesis doctor` on a Docker install reports the disk encryption of the host, not of the container's mount. It no longer warns that there are no service units, since Docker runs the containers.
  - When `keyring migrate` finds every secret file already encrypted, it now prints one line instead of a table of zeros.

- Updated dependencies
  - @omnesis/config@0.7.6
  - @omnesis/source-sdk@0.7.6
  - @omnesis/types@0.7.6

## 0.7.5

### Patch Changes

- @omnesis/config@0.7.5
  - @omnesis/source-sdk@0.7.5
  - @omnesis/types@0.7.5

## 0.7.4

### Patch Changes

- @omnesis/config@0.7.4
  - @omnesis/source-sdk@0.7.4
  - @omnesis/types@0.7.4

## 0.7.3

### Patch Changes

- @omnesis/config@0.7.3
  - @omnesis/source-sdk@0.7.3
  - @omnesis/types@0.7.3

## 0.7.2

### Patch Changes

- @omnesis/config@0.7.2
  - @omnesis/source-sdk@0.7.2
  - @omnesis/types@0.7.2

## 0.7.1

### Patch Changes

- @omnesis/config@0.7.1
  - @omnesis/source-sdk@0.7.1
  - @omnesis/types@0.7.1

## 0.7.0

### Patch Changes

- @omnesis/config@0.7.0
  - @omnesis/source-sdk@0.7.0
  - @omnesis/types@0.7.0

## 0.6.0

### Patch Changes

- @omnesis/config@0.6.0
- @omnesis/source-sdk@0.6.0
- @omnesis/types@0.6.0

## 0.5.14

### Patch Changes

- @omnesis/config@0.5.14
- @omnesis/source-sdk@0.5.14
- @omnesis/types@0.5.14

## 0.5.13

### Patch Changes

- @omnesis/config@0.5.13
- @omnesis/source-sdk@0.5.13
- @omnesis/types@0.5.13

## 0.5.12

### Patch Changes

- @omnesis/config@0.5.12
- @omnesis/source-sdk@0.5.12
- @omnesis/types@0.5.12

## 0.5.11

### Patch Changes

- @omnesis/config@0.5.11
- @omnesis/source-sdk@0.5.11
- @omnesis/types@0.5.11

## 0.5.10

### Patch Changes

- @omnesis/config@0.5.10
- @omnesis/source-sdk@0.5.10
- @omnesis/types@0.5.10

## 0.5.9

### Patch Changes

- @omnesis/config@0.5.9
- @omnesis/source-sdk@0.5.9
- @omnesis/types@0.5.9

## 0.5.8

### Patch Changes

- @omnesis/config@0.5.8
- @omnesis/source-sdk@0.5.8
- @omnesis/types@0.5.8

## 0.5.7

### Patch Changes

- @omnesis/config@0.5.7
- @omnesis/source-sdk@0.5.7
- @omnesis/types@0.5.7

## 0.5.6

### Patch Changes

- @omnesis/config@0.5.6
- @omnesis/source-sdk@0.5.6
- @omnesis/types@0.5.6

## 0.5.5

### Patch Changes

- @omnesis/config@0.5.5
- @omnesis/source-sdk@0.5.5
- @omnesis/types@0.5.5

## 0.5.4

### Patch Changes

- @omnesis/config@0.5.4
- @omnesis/source-sdk@0.5.4
- @omnesis/types@0.5.4

## 0.5.3

### Patch Changes

- @omnesis/config@0.5.3
- @omnesis/source-sdk@0.5.3
- @omnesis/types@0.5.3

## 0.5.2

### Patch Changes

- @omnesis/config@0.5.2
- @omnesis/source-sdk@0.5.2
- @omnesis/types@0.5.2

## 0.5.1

### Patch Changes

- @omnesis/config@0.5.1
- @omnesis/source-sdk@0.5.1
- @omnesis/types@0.5.1

## 0.5.0

### Patch Changes

- @omnesis/config@0.5.0
- @omnesis/source-sdk@0.5.0
- @omnesis/types@0.5.0

## 0.4.23

### Patch Changes

- @omnesis/config@0.4.23
- @omnesis/source-sdk@0.4.23
- @omnesis/types@0.4.23

## 0.4.22

### Patch Changes

- @omnesis/config@0.4.22
- @omnesis/source-sdk@0.4.22
- @omnesis/types@0.4.22

## 0.4.21

### Patch Changes

- @omnesis/config@0.4.21
- @omnesis/source-sdk@0.4.21
- @omnesis/types@0.4.21

## 0.4.20

### Patch Changes

- @omnesis/config@0.4.20
- @omnesis/source-sdk@0.4.20
- @omnesis/types@0.4.20

## 0.4.19

### Patch Changes

- @omnesis/config@0.4.19
- @omnesis/source-sdk@0.4.19
- @omnesis/types@0.4.19

## 0.4.18

### Patch Changes

- @omnesis/config@0.4.18
- @omnesis/source-sdk@0.4.18
- @omnesis/types@0.4.18

## 0.4.17

### Patch Changes

- @omnesis/config@0.4.17
- @omnesis/source-sdk@0.4.17
- @omnesis/types@0.4.17

## 0.4.16

### Patch Changes

- @omnesis/config@0.4.16
- @omnesis/source-sdk@0.4.16
- @omnesis/types@0.4.16

## 0.4.15

### Patch Changes

- @omnesis/config@0.4.15
- @omnesis/source-sdk@0.4.15
- @omnesis/types@0.4.15

## 0.4.14

### Patch Changes

- @omnesis/config@0.4.14
- @omnesis/source-sdk@0.4.14
- @omnesis/types@0.4.14

## 0.4.13

### Patch Changes

- @omnesis/config@0.4.13
- @omnesis/source-sdk@0.4.13
- @omnesis/types@0.4.13

## 0.4.12

### Patch Changes

- @omnesis/config@0.4.12
- @omnesis/source-sdk@0.4.12
- @omnesis/types@0.4.12

## 0.4.11

### Patch Changes

- @omnesis/config@0.4.11
- @omnesis/source-sdk@0.4.11
- @omnesis/types@0.4.11

## 0.4.10

### Patch Changes

- @omnesis/config@0.4.10
- @omnesis/source-sdk@0.4.10
- @omnesis/types@0.4.10

## 0.4.9

### Patch Changes

- @omnesis/config@0.4.9
- @omnesis/source-sdk@0.4.9
- @omnesis/types@0.4.9

## 0.4.8

### Patch Changes

- @omnesis/config@0.4.8
- @omnesis/source-sdk@0.4.8
- @omnesis/types@0.4.8

## 0.4.7

### Patch Changes

- @omnesis/config@0.4.7
- @omnesis/source-sdk@0.4.7
- @omnesis/types@0.4.7

## 0.4.6

### Patch Changes

- @omnesis/config@0.4.6
- @omnesis/source-sdk@0.4.6
- @omnesis/types@0.4.6

## 0.4.5

### Patch Changes

- @omnesis/config@0.4.5
- @omnesis/source-sdk@0.4.5
- @omnesis/types@0.4.5

## 0.4.4

### Patch Changes

- @omnesis/config@0.4.4
- @omnesis/source-sdk@0.4.4
- @omnesis/types@0.4.4

## 0.4.3

### Patch Changes

- @omnesis/config@0.4.3
- @omnesis/source-sdk@0.4.3
- @omnesis/types@0.4.3

## 0.4.2

### Patch Changes

- @omnesis/config@0.4.2
- @omnesis/source-sdk@0.4.2
- @omnesis/types@0.4.2

## 0.4.1

### Patch Changes

- Release the latest stable Omnesis fixes and store-review compatibility updates.
  - @omnesis/config@0.4.1
  - @omnesis/source-sdk@0.4.1
  - @omnesis/types@0.4.1

## 0.4.0

### Minor Changes

- 56a13a5: Replace legacy external-agent MCP access with one OAuth-protected HTTP resource backed by principals, revisioned grants, independently revocable credentials, Portal approval, and managed OpenClaw and Hermes enrollment. Grants can independently authorize Direct and Answer over all sources, an explicit source-instance allowlist, or a denylist whose future-source behavior is shown before approval. Answer grants select a reusable named privacy-policy family with immutable edit, fork, template, and restore history, or explicitly opt into unreviewed release. Existing grants remain editable without reauthorizing the client, and code-gated authorization requests can be reviewed from a paired iPhone after a private notification.

### Patch Changes

- Updated dependencies [56a13a5]
  - @omnesis/config@0.4.0
  - @omnesis/types@0.4.0
  - @omnesis/source-sdk@0.4.0

## 0.3.0

### Minor Changes

- 0399f47: Add local Pi, Claude Code, and Codex session sources. Index prompts and completed replies. Exclude tool traces, hidden reasoning, and subagent sessions.

### Patch Changes

- Updated dependencies [0399f47]
  - @omnesis/source-sdk@0.3.0
  - @omnesis/config@0.3.0
  - @omnesis/types@0.3.0
