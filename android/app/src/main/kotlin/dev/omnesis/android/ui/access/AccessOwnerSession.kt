// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.http.StepUpConfirm

/**
 * The paired gateway as the pages that manage agents use it. [ownerActions] is whether it takes the owner's
 * decisions from this phone, and [confirm] shows the passkey page when it asks for one.
 */
internal class AccessOwnerSession(
    val admin: AdminClient,
    val confirm: StepUpConfirm?,
    val ownerActions: Boolean,
    val watches: Boolean = false,
    val tailscaleDevice: Boolean = false,
    /** False once the phone is paired with something else, whose pages an older answer must not reach. */
    val isCurrent: () -> Boolean = { true },
)

/** Reads the current pairing each time, so that no page keeps a gateway the phone has left. */
internal fun SessionManager.accessOwner(browser: StepUpBrowser): () -> AccessOwnerSession? = {
    session?.let { current ->
        AccessOwnerSession(
            current.admin, browser::confirm, ownerActionsAvailable.value, lab.value.watches, tailscaleEmbed.value,
        ) { session === current }
    }
}
