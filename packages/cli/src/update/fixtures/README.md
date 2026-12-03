The fixtures use the daemon-rendering functions from `scripts/install.sh`
at tags `v0.6.0`, `v0.7.0`, `v0.8.0`, and `v0.8.1`. Paths, identities, hostnames,
and ports are invented. Renderer helpers supply an ordinary bridge-network
installation without custom certificates or shared folders.

The updater entry is a minimal sentinel with a different user identity. The
migration must preserve it and derive home ownership from each daemon instead.
