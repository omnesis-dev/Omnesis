# Unsigned macOS build input

The workflow artifact contains two complete build inputs for its named
architecture:

| Archive                            | Configuration | Purpose                                                                           |
| ---------------------------------- | ------------- | --------------------------------------------------------------------------------- |
| `Omnesis-unsigned.zip`             | Release       | Distribution-build qualification; requires distribution signing and notarization. |
| `Omnesis-development-unsigned.zip` | Debug         | Isolated local development QA after development signing.                          |

Neither archive can run a managed library while unsigned: Omnesis requires an
Apple-issued signing identity and a consistent signing team for its app,
background helper and runtime executables. Each archive contains an `Omnesis.app`;
extract them into separate directories.

For isolated development QA, sign the complete Debug app with a local Apple
Development identity. A development signature does not satisfy the Release
updater's Gatekeeper assessment. The Debug updater still verifies the full
same-team signature and runtime identity of a retained application, while leaving
the Release and downloaded-installer distribution checks intact. Do not disable
the integrity checks or substitute an unsigned helper. Development signing does
not establish Developer ID distribution, notarization, installed permissions or
release acceptance.

Debug apps launch their managed children in development mode, preserving an
explicit test mode. Installation telemetry stays unavailable during development
QA, including when the bundled runtime uses the published package layout.

This artifact is a build input, not an installable release. Public releases use
the separately signed and notarized installer.
