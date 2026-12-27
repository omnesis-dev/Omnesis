// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.LabFlags
import dev.omnesis.android.transport.dto.ResyncMode

// The words of a source's Resync sheet.

@get:StringRes
internal val ResyncMode.title: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.resync_in_place
        ResyncMode.FROM_SCRATCH -> R.string.resync_from_scratch
    }

/** What the mode does, in a few words under its name. */
@get:StringRes
internal val ResyncMode.summary: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.source_admin_resync_in_place_summary
        ResyncMode.FROM_SCRATCH -> R.string.source_admin_resync_from_scratch_summary
    }

/** What the mode does to the whole source, which it names. */
@get:StringRes
internal val ResyncMode.body: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.resync_in_place_body
        ResyncMode.FROM_SCRATCH -> R.string.resync_from_scratch_body
    }

/** What the mode does to what one device sent; it names the device, then the source. */
@get:StringRes
internal val ResyncMode.deviceBody: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.source_admin_member_in_place
        ResyncMode.FROM_SCRATCH -> R.string.source_admin_member_from_scratch
    }

@get:StringRes
internal val ResyncMode.confirm: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.source_detail_resync
        ResyncMode.FROM_SCRATCH -> R.string.resync_delete_confirm
    }

/**
 * Whether a from-scratch resync should say what it does to what the Brain built: only on an
 * experimental gateway with the Brain switched on.
 */
fun resyncBrainNote(experimental: Boolean, lab: LabFlags): Boolean = experimental && lab.brain
