// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a source's detail offers its Settings. */
class SourceSettingsOfferedTest {
    @Test fun offeredWhereTheGatewayServesThem() {
        assertTrue(sourceSettingsOffered(gatewayServesSettings = true, isInternal = false, archived = false))
    }

    @Test fun hiddenOnAGatewayWithoutTheRoutes() {
        assertFalse(sourceSettingsOffered(gatewayServesSettings = false, isInternal = false, archived = false))
    }

    @Test fun hiddenForInternalAndArchivedSources() {
        assertFalse(sourceSettingsOffered(gatewayServesSettings = true, isInternal = true, archived = false))
        assertFalse(sourceSettingsOffered(gatewayServesSettings = true, isInternal = false, archived = true))
    }
}
