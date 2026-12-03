// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The main database's schema versions, as `PRAGMA user_version` records them.
 *
 * `omnesis.db` migrated through a numbered chain up to
 * {@link LEGACY_SCHEMA_HEAD}. That chain is closed: every later migration is
 * identified by a key and recorded in `applied_migrations`, so two branches
 * of the code (a patch release and `main`, or a fork and upstream) can each
 * add migrations without their numbers colliding.
 *
 * Once a database has run the whole numbered chain, its `user_version` is set
 * to {@link KEYED_SCHEMA_VERSION} and never changes again. The number is far
 * above any numbered version, so a gateway built before keyed migrations
 * existed reads such a database as newer than itself and takes its downgrade
 * path instead of treating it as one it fully understands.
 *
 * This dependency-free module is also read by the compiled container
 * entrypoint before installing a seeded-state artifact. Keep the constants
 * here rather than loading the complete migration graph at container boot.
 */

/** The last numbered migration. Fixed: new migrations are keyed. */
export const LEGACY_SCHEMA_HEAD = 225;

/** `user_version` of a database whose migrations are recorded by key. */
export const KEYED_SCHEMA_VERSION = 1_000_000;

/** The highest `user_version` this build writes to `omnesis.db`. */
export const LATEST_SCHEMA_VERSION = KEYED_SCHEMA_VERSION;
