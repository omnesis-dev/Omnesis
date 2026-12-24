// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** What the Access page opens besides its levels. */
@RunWith(RobolectricTestRunner::class)
class AccessHomeInteractionTest {
    @get:Rule val compose = createComposeRule()
    private var hooks = 0
    private var connects = 0

    private val deleted = mutableListOf<String>()
    private var draft by mutableStateOf<AccessLevelDraft?>(null)

    private fun show(levels: List<AccessLevelSummary>) = compose.setContent {
        val overview = AccessOverview(principals = emptyList(), sources = emptyList(), levels = levels)
        OmnesisTheme {
            AccessHomeContent(
                AccessManagementState(overview, draft),
                FakeFilterGateway(), onClose = { draft = null }, onEdit = { draft = AccessLevelDraft.opening(it, overview) }, onDelete = { deleted += it.name }, onConnect = { connects += 1 }, onOpenApprovalHook = { hooks += 1 },
            )
        }
    }

    @Test fun theApprovalHookOpensFromBelowTheLevels() {
        show(listOf(AccessLevelSummary("level-example", "Research assistant", 1, emptyList(), 1)))
        compose.onNodeWithText("Approval hook").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, hooks) }
        compose.onNodeWithText("Connect an agent").assertDoesNotExist()
    }

    /** Deleting a level is offered on its own page, is confirmed, and leads back to the list. */
    @Test fun aLevelIsDeletedFromItsPage() {
        show(listOf(AccessLevelSummary("level-example", "Research assistant", 1, emptyList(), 0)))
        compose.onNodeWithText("Research assistant").performClick()
        compose.onNodeWithText("Delete access level…").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(emptyList<String>(), deleted) }
        compose.onNodeWithText("Delete").performClick()
        compose.runOnIdle { assertEquals(listOf("Research assistant"), deleted) }
        compose.onNodeWithText("Approval hook").assertExists()
    }

    @Test fun anEmptyPageOffersToConnectAnAgent() {
        show(emptyList())
        compose.onNodeWithText("Connect an agent").performClick()
        compose.runOnIdle { assertEquals(1, connects) }
    }
}
