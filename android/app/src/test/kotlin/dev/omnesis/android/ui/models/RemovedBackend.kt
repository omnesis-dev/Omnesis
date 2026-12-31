// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.ModelBehaviorSettings
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ResolvedAssignment

internal const val REMOVED_BACKEND_REASON = "Unknown backend \"studio\" in assignment \"studio/small\""
internal const val REMOVED_BACKEND_WORDS = "The service this used was removed. Choose another model."

/**
 * The overview as the gateway sends it once the backend chosen for [roles] was removed: the choice stays, and
 * resolves to nothing. An older gateway sends no [reasonCode].
 */
internal fun ModelsOverview.withRemovedBackend(vararg roles: String, reasonCode: String? = "service_removed"): ModelsOverview = copy(
    assignmentDisplays = assignmentDisplays - roles.toSet(),
    inference = inference.copy(
        assignments = inference.assignments + roles.associateWith { ResolvedAssignment("unresolved", reason = REMOVED_BACKEND_REASON, reasonCode = reasonCode) },
    ),
    modelSettings = modelSettings + roles.associateWith { ModelBehaviorSettings(assignment = "studio/small") },
)
