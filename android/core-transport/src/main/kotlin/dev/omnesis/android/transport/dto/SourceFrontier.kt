// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * `POST /sync-state/:sourceId/frontier`: how current this phone leaves one
 * source. Mirrors `SourceFrontierReport` in
 * `packages/types/src/source-frontier.ts`; every time is ISO 8601 in UTC.
 */
@Serializable
data class SourceFrontierBody(
    /** When the pass began reading the phone's data. Whatever happened after may be missing. */
    val readStartedAt: String,
    val sentAt: String,
    /** How long this phone usually leaves between two passes. */
    val normalDelayMs: Long,
    /** What the pass could not read, in the source's words. */
    val gaps: List<String>? = null,
    /** What was read and still waits on the phone. */
    val queued: SourceBacklogBody? = null,
)

@Serializable
data class SourceBacklogBody(val count: Int, val oldestAt: String? = null)
