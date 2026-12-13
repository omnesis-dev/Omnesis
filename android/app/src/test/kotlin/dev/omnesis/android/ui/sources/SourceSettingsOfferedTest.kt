// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.dto.SourceRecord
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a source's detail offers its Settings, and when its settings offer Save and resync. */
class SourceSettingsOfferedTest {
    private fun offered(
        gatewayServesSettings: Boolean = true,
        isInternal: Boolean = false,
        archived: Boolean = false,
        hasSettings: Boolean? = null,
    ) = sourceSettingsOffered(gatewayServesSettings, isInternal, archived, hasSettings)

    @Test fun offeredWhereTheGatewayServesThem() {
        assertTrue(offered())
        assertTrue(offered(hasSettings = true))
    }

    @Test fun hiddenOnAGatewayWithoutTheRoutes() {
        assertFalse(offered(gatewayServesSettings = false))
    }

    @Test fun hiddenForInternalAndArchivedSources() {
        assertFalse(offered(isInternal = true))
        assertFalse(offered(archived = true))
    }

    @Test fun hiddenForASourceWithoutSettings() {
        assertFalse(offered(hasSettings = false))
    }

    @Test fun saveAndResyncIsNotOfferedForASourceThatCannotBeReadAgain() {
        fun source(modes: List<String>?) = SourceRecord(id = "notes-synth:main", type = "notes-synth", resyncModes = modes)
        assertTrue(canResyncSource(null))
        assertTrue(canResyncSource(source(null)))
        assertTrue(canResyncSource(source(listOf("in-place"))))
        assertFalse(canResyncSource(source(emptyList())))
    }
}
