// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ResolvedAssignment
import org.junit.Assert.assertEquals
import org.junit.Test

class ModelStartingTest {
    private var now = 1_000L
    private val starting = ModelStarting { now }

    private fun overview(assignment: ResolvedAssignment) =
        ModelsOverview(inference = InferenceOverview(assignments = mapOf("ocr" to assignment)))

    private val loading = overview(ResolvedAssignment("http", available = false, reason = "The model server does not answer."))

    @Test fun a_model_just_chosen_is_starting_for_its_first_minute() {
        assertEquals("nothing was chosen here", emptySet<String>(), starting.roles(loading))
        starting.chosen("ocr")
        assertEquals(setOf("ocr"), starting.roles(loading))
        now += ModelStarting.START_MS - 1
        assertEquals(setOf("ocr"), starting.roles(loading))
        now += 1
        assertEquals(emptySet<String>(), starting.roles(loading))
    }

    @Test fun it_is_no_longer_starting_once_it_answers_or_is_taken_away() {
        starting.chosen("ocr")
        assertEquals(emptySet<String>(), starting.roles(overview(ResolvedAssignment("http", available = true))))
        assertEquals(emptySet<String>(), starting.roles(ModelsOverview()))
        starting.cleared("ocr")
        assertEquals(emptySet<String>(), starting.roles(loading))
    }
}
