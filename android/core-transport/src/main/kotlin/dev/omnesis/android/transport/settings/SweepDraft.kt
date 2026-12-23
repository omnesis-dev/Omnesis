// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.dto.SweepList
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.text.Normalizer
import java.util.Locale

/** A sweep as it is being written. */
data class SweepDraft(
    val id: String = "",
    val name: String = "",
    val days: Int = 7,
    /** `HH:mm`, or null to let the gateway pick a time. */
    val at: String? = null,
    val enabled: Boolean = true,
    val steeringPrompt: String = "",
    val isNew: Boolean = true,
    /** Sent back unchanged; the gateway clears it from a file that is saved without it. */
    val temporalAnnotationPrimeDays: Double? = null,
) {
    enum class Problem { ID, PROMPT }

    constructor(sweep: SweepList.Sweep) : this(
        id = sweep.id,
        name = sweep.name,
        days = sweep.days,
        // A time the gateway picked stays the gateway's to move.
        at = sweep.at.takeIf { sweep.anchorExplicit != false },
        enabled = sweep.enabled,
        steeringPrompt = sweep.steeringPrompt.orEmpty(),
        isNew = false,
        temporalAnnotationPrimeDays = sweep.temporalAnnotationPrimeDays,
    )

    val problem: Problem?
        get() = when {
            isNew && !ID.matches(id) -> Problem.ID
            steeringPrompt.isBlank() -> Problem.PROMPT
            else -> null
        }

    internal fun body(): JsonObject = buildJsonObject {
        put("name", name.trim().ifEmpty { id })
        put("cadenceHours", days * 24)
        put("at", at)
        put("enabled", enabled)
        put("steeringPrompt", steeringPrompt)
        temporalAnnotationPrimeDays?.let { put("temporalAnnotationPrimeDays", it) }
    }

    companion object {
        private val ID = Regex("[a-z0-9][a-z0-9-]{0,63}")
        private val MARKS = Regex("\\p{Mn}+")

        /** An id made from the name, until the owner writes one. */
        fun suggestedId(name: String): String =
            Normalizer.normalize(name, Normalizer.Form.NFD).replace(MARKS, "").lowercase(Locale.ROOT)
                .split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }.joinToString("-").take(64)
    }
}
