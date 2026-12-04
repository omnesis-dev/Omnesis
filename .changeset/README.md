# Changesets

Version management for the `omnesis` + `@omnesis/*` graph. All packages
version in lockstep (the `fixed` group in `config.json`) — one product version
across gateway, collector, CLI, providers, and runner.

Add an entry with `npx changeset`: describe the user-visible change and pick a bump level.

Use the release conductor for versioning and release preparation:

1. `npm run release -- plan [x.y.z]` inspects pending changes and blockers.
2. `npm run release -- version <x.y.z>` consumes changesets, writes changelogs,
   synchronizes package and native marketing versions, and refreshes the lockfile.
3. `npm run release -- pr` opens or refreshes the release pull request.
4. After the required review and qualification, `npm run release -- tag [x.y.z]`
   runs preflight and creates the annotated tag locally. The conductor never pushes.

A release can use a frozen candidate on a release branch while unrelated work
continues on main. Use the shared `$release-candidate` skill in Codex or
`/release-candidate` in Claude Code; both use the same
[canonical workflow](../.agents/skills/release-candidate/SKILL.md).
Follow [the release guide](../docs/releasing.md) for branch creation, fixes landed
on main before backporting, qualification of the exact candidate commit, and
release authorization. Creating or publishing a tag requires the maintainer's
explicit instruction; preparing a candidate does not authorize it.

Pushing the authorized release tag triggers the release workflow, which creates
the GitHub Release and publishes container images unless image publication is
disabled. npm publication requires `OMNESIS_RELEASE_PUBLISH=1`.

Workspace dependencies stay `"*"` in the repo (so dev tooling resolves
TypeScript source directly); `@omnesis/*` dependencies are pinned to the
lockstep version at publish time by `scripts/release/transform-manifest.mjs`.
See `docs/releasing.md` for the full story.
