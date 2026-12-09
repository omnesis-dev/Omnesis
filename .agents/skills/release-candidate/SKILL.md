---
name: release-candidate
description: Freeze, audit, fix and qualify an Omnesis release candidate from a chosen main commit while main advances. Use for preparing or resuming a release branch, including the first minor release; publication requires operator authorization.
---

Prepare a release with fixed scope using the existing release conductor. Read
`AGENTS.md` and `docs/releasing.md`, especially **Frozen release candidates**,
**Patch releases** (line ownership and migrations), and the publication gates.
Read `docs/upgrade-compatibility.md` for the historical cohort and its coverage
limits; it complements full validation, native and installer evidence.
Follow local worktree and check-admission instructions. Codex invokes this skill
as `$release-candidate`; Claude Code invokes it as `/release-candidate` through
its symlink to this same directory.

## Requested scope

Honor the requested stage. **Audit only** means inspect and report, without
fixes, versioning, pushes or workflow dispatch. **Prepare** means perform the
requested fixes and qualification; it does not itself authorize merges, tags or
publication. **Release** carries only the operator's explicit release scope.
Record that scope and preserve existing authorization when resuming.

## Start or resume

Use the requested version and main commit; when asked for latest main, fetch and
resolve it once. If either choice is missing and cannot be inferred from the
request, inspect existing release branches and report the proposed selection
before asking for the missing choice. Do not create a release for a different
version or include newer main commits implicitly.

Create a separate candidate worktree and run `scripts/setup-worktree.sh` as in
the guide. For a patch of an existing tag, use **Patch releases** instead of
pretending the tag is a main commit.

Before editing, create or read the audit record described in the guide. Preserve
its initial base SHA. Verify the worktree, branch and current SHA on resumption;
reconcile any changes with their owner before reusing old evidence. Never reset
an existing branch or silently overwrite another session's audit record.
If preparation or qualification is requested and the base predates the tooling,
bring only the documented tooling files onto the candidate and validate them.
For audit-only requests, report that limitation without changing the audited tree.

## Audit and converge

Apply `$omnesis-review` (Codex) or `/omnesis-review` (Claude Code) to the full
release delta from the preceding release plus candidate fixes and dirty files.
Read relevant architecture and native instructions for the affected areas.
Establish focused baselines, investigate findings, and track owners and evidence
in the audit record. Distinguish confirmed defects from unverified risks.

When fixes are in scope, follow the guide's main-first fix and cherry-pick
procedure for each defect. Use separate fix worktrees, preserve regression coverage and changesets, inspect
backport dependencies and conflicts, and rerun checks on the candidate. Avoid
merging main into the candidate. Check migration keys and ordering as well as
code. Re-review coherent fixes along the way and after substantial follow-ups.

When qualification is in scope, push the candidate branch before PRs or CI
dispatch as documented in the guide. Use repository commands for versioning and
qualification, including `release -- plan`, `release -- version`, release PRs targeting the candidate
branch, and full-validation plus historical upgrade-compatibility dispatch on
the exact final SHA. Both must be green before tagging. The historical gate also
checks current baseline identities; a newer tag can invalidate old evidence. Respect existing
merge authorization; preparing a candidate does not authorize merging fixes or
release PRs. Follow the host's CI wait/monitor instructions; a queued run or a
passing phase is not a passing run. Every candidate edit invalidates earlier
final qualification. Keep the audit record current.

## Handoff and release decision

Report the target version, frozen base, current candidate SHA, branch/worktree,
audit record path, findings and owners, main/backport SHAs, validation and upgrade
results with tested SHAs, and remaining blockers. For queued checks, distinguish
wait time from run time. Do not call an untested candidate release-ready.

Preparation does not authorize tagging or publication. Complete the requested
audit and qualification before requesting a release decision. Once the operator
authorizes tagging or publication, carry out that scope with the conductor and explicit tag push from the validated SHA;
never move or overwrite a release tag. If authorization was already explicit,
do not request it again. Record the released metadata on main with `sync-main`
from a separate main-based worktree using current main tooling, and prepare
its review branch; merge only with authorization. If the release preparation PR
was squash-merged, retain and fetch its reviewed original head and use
`sync-main <version> --prep-ref <preparation-commit>` (first with `--dry-run`).
The ref must have exactly the published tag's Git tree and contain the base
release. It supplies deletion history for changesets added and consumed inside
the squash; no changelog-text inference is permitted. Check that unrelated or
edited pending notes remain, new changelogs belong to matching packages on main,
all product workspaces and their lock entries carry the version, and third-party
locks and native build counters stay unchanged. Keep subsequent patch releases
on the same release lineage.
