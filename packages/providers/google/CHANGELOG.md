# @omnesis/provider-google

## 0.10.7

### Patch Changes

- @omnesis/config@0.10.7
  - @omnesis/core@0.10.7
  - @omnesis/source-sdk@0.10.7
  - @omnesis/types@0.10.7

## 0.10.6

### Patch Changes

- @omnesis/config@0.10.6
  - @omnesis/core@0.10.6
  - @omnesis/source-sdk@0.10.6
  - @omnesis/types@0.10.6

## 0.10.5

### Patch Changes

- @omnesis/config@0.10.5
  - @omnesis/core@0.10.5
  - @omnesis/source-sdk@0.10.5
  - @omnesis/types@0.10.5

## 0.10.4

### Patch Changes

- @omnesis/config@0.10.4
  - @omnesis/core@0.10.4
  - @omnesis/source-sdk@0.10.4
  - @omnesis/types@0.10.4

## 0.10.3

### Patch Changes

- @omnesis/config@0.10.3
  - @omnesis/core@0.10.3
  - @omnesis/source-sdk@0.10.3
  - @omnesis/types@0.10.3

## 0.10.2

### Patch Changes

- @omnesis/config@0.10.2
  - @omnesis/core@0.10.2
  - @omnesis/source-sdk@0.10.2
  - @omnesis/types@0.10.2

## 0.10.1

### Patch Changes

- @omnesis/config@0.10.1
  - @omnesis/core@0.10.1
  - @omnesis/source-sdk@0.10.1
  - @omnesis/types@0.10.1

## 0.10.0

### Patch Changes

- @omnesis/config@0.10.0
  - @omnesis/core@0.10.0
  - @omnesis/source-sdk@0.10.0
  - @omnesis/types@0.10.0

## 0.9.0

### Patch Changes

- dac843b: Preserve Gmail draft identities across collector upgrades, edits and in-place resyncs so unchanged drafts deleted for good do not return under a new identity. Retain existing draft namespace identities and protect sent mail when retiring legacy raw draft identities.

  Disabling draft indexing removes tracked drafts without making draft requests. Older untracked copies can remain and may need manual removal.

  Older collectors can discard the added identity tracking. Unrecorded older revision aliases cannot be reconstructed, and deleting a legacy raw draft identity for good can also suppress sent mail that retains that same message id.

- d769e26: Reconcile an indexed Gmail draft when it is sent or discarded between listing and reading it, while protecting ordinary sent mail. Keep its reconciliation bookmark when a successful reply is unreadable, so a later sync can update or remove the saved draft.

  Preserve raw-message draft identities from released cursors during the first reconciliation after an upgrade, even when mail history has no changes. Only confirmed draft revisions that are not active identity anchors are eligible for raw-copy cleanup; ordinary sent mail is protected.

- Updated dependencies [f407e83]
  - @omnesis/core@0.9.0
  - @omnesis/config@0.9.0
  - @omnesis/source-sdk@0.9.0
  - @omnesis/types@0.9.0

## 0.8.1

### Patch Changes

- @omnesis/config@0.8.1
  - @omnesis/core@0.8.1
  - @omnesis/source-sdk@0.8.1
  - @omnesis/types@0.8.1

## 0.8.0

### Patch Changes

- Updated dependencies [884a6de]
- Updated dependencies [ece9a88]
  - @omnesis/source-sdk@0.8.0
  - @omnesis/config@0.8.0
  - @omnesis/core@0.8.0
  - @omnesis/types@0.8.0

## 0.7.8

### Patch Changes

- @omnesis/config@0.7.8
  - @omnesis/core@0.7.8
  - @omnesis/source-sdk@0.7.8
  - @omnesis/types@0.7.8

## 0.7.7

### Patch Changes

- Updated dependencies [55df1c9]
  - @omnesis/core@0.7.7
  - @omnesis/config@0.7.7
  - @omnesis/source-sdk@0.7.7
  - @omnesis/types@0.7.7

## 0.7.6

### Patch Changes

- Updated dependencies [e0f83b3]
- Updated dependencies
  - @omnesis/core@0.7.6
  - @omnesis/config@0.7.6
  - @omnesis/source-sdk@0.7.6
  - @omnesis/types@0.7.6

## 0.7.5

### Patch Changes

- @omnesis/config@0.7.5
  - @omnesis/core@0.7.5
  - @omnesis/source-sdk@0.7.5
  - @omnesis/types@0.7.5

## 0.7.4

### Patch Changes

- @omnesis/config@0.7.4
  - @omnesis/core@0.7.4
  - @omnesis/source-sdk@0.7.4
  - @omnesis/types@0.7.4

## 0.7.3

### Patch Changes

- @omnesis/config@0.7.3
  - @omnesis/core@0.7.3
  - @omnesis/source-sdk@0.7.3
  - @omnesis/types@0.7.3

## 0.7.2

### Patch Changes

- @omnesis/config@0.7.2
  - @omnesis/core@0.7.2
  - @omnesis/source-sdk@0.7.2
  - @omnesis/types@0.7.2

## 0.7.1

### Patch Changes

- @omnesis/config@0.7.1
  - @omnesis/core@0.7.1
  - @omnesis/source-sdk@0.7.1
  - @omnesis/types@0.7.1

## 0.7.0

### Patch Changes

- @omnesis/config@0.7.0
  - @omnesis/core@0.7.0
  - @omnesis/source-sdk@0.7.0
  - @omnesis/types@0.7.0

## 0.6.0

### Patch Changes

- @omnesis/config@0.6.0
- @omnesis/core@0.6.0
- @omnesis/source-sdk@0.6.0
- @omnesis/types@0.6.0

## 0.5.14

### Patch Changes

- @omnesis/config@0.5.14
- @omnesis/core@0.5.14
- @omnesis/source-sdk@0.5.14
- @omnesis/types@0.5.14

## 0.5.13

### Patch Changes

- @omnesis/config@0.5.13
- @omnesis/core@0.5.13
- @omnesis/source-sdk@0.5.13
- @omnesis/types@0.5.13

## 0.5.12

### Patch Changes

- @omnesis/config@0.5.12
- @omnesis/core@0.5.12
- @omnesis/source-sdk@0.5.12
- @omnesis/types@0.5.12

## 0.5.11

### Patch Changes

- @omnesis/config@0.5.11
- @omnesis/core@0.5.11
- @omnesis/source-sdk@0.5.11
- @omnesis/types@0.5.11

## 0.5.10

### Patch Changes

- @omnesis/config@0.5.10
- @omnesis/core@0.5.10
- @omnesis/source-sdk@0.5.10
- @omnesis/types@0.5.10

## 0.5.9

### Patch Changes

- @omnesis/config@0.5.9
- @omnesis/core@0.5.9
- @omnesis/source-sdk@0.5.9
- @omnesis/types@0.5.9

## 0.5.8

### Patch Changes

- @omnesis/config@0.5.8
- @omnesis/core@0.5.8
- @omnesis/source-sdk@0.5.8
- @omnesis/types@0.5.8

## 0.5.7

### Patch Changes

- @omnesis/config@0.5.7
- @omnesis/core@0.5.7
- @omnesis/source-sdk@0.5.7
- @omnesis/types@0.5.7

## 0.5.6

### Patch Changes

- @omnesis/config@0.5.6
- @omnesis/core@0.5.6
- @omnesis/source-sdk@0.5.6
- @omnesis/types@0.5.6

## 0.5.5

### Patch Changes

- @omnesis/config@0.5.5
- @omnesis/core@0.5.5
- @omnesis/source-sdk@0.5.5
- @omnesis/types@0.5.5

## 0.5.4

### Patch Changes

- @omnesis/config@0.5.4
- @omnesis/core@0.5.4
- @omnesis/source-sdk@0.5.4
- @omnesis/types@0.5.4

## 0.5.3

### Patch Changes

- @omnesis/config@0.5.3
- @omnesis/core@0.5.3
- @omnesis/source-sdk@0.5.3
- @omnesis/types@0.5.3

## 0.5.2

### Patch Changes

- @omnesis/config@0.5.2
- @omnesis/core@0.5.2
- @omnesis/source-sdk@0.5.2
- @omnesis/types@0.5.2

## 0.5.1

### Patch Changes

- @omnesis/config@0.5.1
- @omnesis/core@0.5.1
- @omnesis/source-sdk@0.5.1
- @omnesis/types@0.5.1

## 0.5.0

### Patch Changes

- @omnesis/config@0.5.0
- @omnesis/core@0.5.0
- @omnesis/source-sdk@0.5.0
- @omnesis/types@0.5.0

## 0.4.23

### Patch Changes

- @omnesis/config@0.4.23
- @omnesis/core@0.4.23
- @omnesis/source-sdk@0.4.23
- @omnesis/types@0.4.23

## 0.4.22

### Patch Changes

- @omnesis/config@0.4.22
- @omnesis/core@0.4.22
- @omnesis/source-sdk@0.4.22
- @omnesis/types@0.4.22

## 0.4.21

### Patch Changes

- @omnesis/config@0.4.21
- @omnesis/core@0.4.21
- @omnesis/source-sdk@0.4.21
- @omnesis/types@0.4.21

## 0.4.20

### Patch Changes

- @omnesis/config@0.4.20
- @omnesis/core@0.4.20
- @omnesis/source-sdk@0.4.20
- @omnesis/types@0.4.20

## 0.4.19

### Patch Changes

- @omnesis/config@0.4.19
- @omnesis/core@0.4.19
- @omnesis/source-sdk@0.4.19
- @omnesis/types@0.4.19

## 0.4.18

### Patch Changes

- @omnesis/config@0.4.18
- @omnesis/core@0.4.18
- @omnesis/source-sdk@0.4.18
- @omnesis/types@0.4.18

## 0.4.17

### Patch Changes

- @omnesis/config@0.4.17
- @omnesis/core@0.4.17
- @omnesis/source-sdk@0.4.17
- @omnesis/types@0.4.17

## 0.4.16

### Patch Changes

- @omnesis/config@0.4.16
- @omnesis/core@0.4.16
- @omnesis/source-sdk@0.4.16
- @omnesis/types@0.4.16

## 0.4.15

### Patch Changes

- @omnesis/config@0.4.15
- @omnesis/core@0.4.15
- @omnesis/source-sdk@0.4.15
- @omnesis/types@0.4.15

## 0.4.14

### Patch Changes

- @omnesis/config@0.4.14
- @omnesis/core@0.4.14
- @omnesis/source-sdk@0.4.14
- @omnesis/types@0.4.14

## 0.4.13

### Patch Changes

- @omnesis/config@0.4.13
- @omnesis/core@0.4.13
- @omnesis/source-sdk@0.4.13
- @omnesis/types@0.4.13

## 0.4.12

### Patch Changes

- @omnesis/config@0.4.12
- @omnesis/core@0.4.12
- @omnesis/source-sdk@0.4.12
- @omnesis/types@0.4.12

## 0.4.11

### Patch Changes

- @omnesis/config@0.4.11
- @omnesis/core@0.4.11
- @omnesis/source-sdk@0.4.11
- @omnesis/types@0.4.11

## 0.4.10

### Patch Changes

- @omnesis/config@0.4.10
- @omnesis/core@0.4.10
- @omnesis/source-sdk@0.4.10
- @omnesis/types@0.4.10

## 0.4.9

### Patch Changes

- @omnesis/config@0.4.9
- @omnesis/core@0.4.9
- @omnesis/source-sdk@0.4.9
- @omnesis/types@0.4.9

## 0.4.8

### Patch Changes

- @omnesis/config@0.4.8
- @omnesis/core@0.4.8
- @omnesis/source-sdk@0.4.8
- @omnesis/types@0.4.8

## 0.4.7

### Patch Changes

- @omnesis/config@0.4.7
- @omnesis/core@0.4.7
- @omnesis/source-sdk@0.4.7
- @omnesis/types@0.4.7

## 0.4.6

### Patch Changes

- @omnesis/config@0.4.6
- @omnesis/core@0.4.6
- @omnesis/source-sdk@0.4.6
- @omnesis/types@0.4.6

## 0.4.5

### Patch Changes

- @omnesis/config@0.4.5
- @omnesis/core@0.4.5
- @omnesis/source-sdk@0.4.5
- @omnesis/types@0.4.5

## 0.4.4

### Patch Changes

- @omnesis/config@0.4.4
- @omnesis/core@0.4.4
- @omnesis/source-sdk@0.4.4
- @omnesis/types@0.4.4

## 0.4.3

### Patch Changes

- @omnesis/config@0.4.3
- @omnesis/core@0.4.3
- @omnesis/source-sdk@0.4.3
- @omnesis/types@0.4.3

## 0.4.2

### Patch Changes

- @omnesis/config@0.4.2
- @omnesis/core@0.4.2
- @omnesis/source-sdk@0.4.2
- @omnesis/types@0.4.2

## 0.4.1

### Patch Changes

- Updated dependencies
  - @omnesis/core@0.4.1
  - @omnesis/config@0.4.1
  - @omnesis/source-sdk@0.4.1
  - @omnesis/types@0.4.1

## 0.4.0

### Patch Changes

- Updated dependencies [56a13a5]
  - @omnesis/config@0.4.0
  - @omnesis/core@0.4.0
  - @omnesis/types@0.4.0
  - @omnesis/source-sdk@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [0399f47]
  - @omnesis/core@0.3.0
  - @omnesis/source-sdk@0.3.0
  - @omnesis/config@0.3.0
  - @omnesis/types@0.3.0
