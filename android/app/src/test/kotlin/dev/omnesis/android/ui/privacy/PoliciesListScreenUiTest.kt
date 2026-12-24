// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertCountEquals
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessGrantSummary
import dev.omnesis.android.transport.dto.AccessPrincipalSummary
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessAnswerRelease
import dev.omnesis.android.transport.dto.AccessSourceMode
import dev.omnesis.android.transport.dto.AccessSourceBoundary
import dev.omnesis.android.transport.dto.AccessGrantRule
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.Locale

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PoliciesListScreenUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val defaultId = "family-everyday"

    private val families = listOf(
        PrivacyPolicyFamilySummary(
            id = "family-work",
            name = "Work updates",
            currentRevision = "fedcba9876543210fedcba98",
            currentVersion = 2,
            affectedGrantIds = listOf("grant-1"),
        ),
        PrivacyPolicyFamilySummary(
            id = defaultId,
            name = "Everyday policy",
            currentRevision = "0123456789abcdef0123456789abcdef",
            currentVersion = 4,
            affectedGrantIds = listOf("grant-2", "grant-3"),
        ),
        PrivacyPolicyFamilySummary(
            id = "family-archived",
            name = "Retired policy",
            currentRevision = "aaaaaaaaaaaaaaaa",
            archivedAt = 1_782_000_000_000,
            affectedGrantIds = listOf("grant-4"),
        ),
        PrivacyPolicyFamilySummary(
            id = "family-fresh",
            name = "Family plans",
            currentRevision = "bbbbbbbbbbbbbbbb",
        ),
    )

    /* ── Rows ── */

    @Test
    fun rowsLeaveOutArchivedFamiliesAndPutTheDefaultFirstThenTheRestByName() {
        val rows = policyFamilyRows(families, defaultId)

        assertEquals(listOf("Everyday policy", "Family plans", "Work updates"), rows.map { it.name })
        assertEquals(listOf(true, false, false), rows.map { it.isDefault })
        assertEquals(listOf(true, false, true), rows.map { it.inUse })
    }

    @Test
    fun aFamilyWithNoIdIsLeftOutAndARepeatedIdKeepsItsFirstSummary() {
        val rows = policyFamilyRows(
            listOf(
                PrivacyPolicyFamilySummary(id = "", name = "Nameless id"),
                PrivacyPolicyFamilySummary(id = "   ", name = "Blank id"),
                PrivacyPolicyFamilySummary(id = "family-twice", name = "First copy"),
                PrivacyPolicyFamilySummary(id = " family-twice ", name = "Second copy"),
            ),
            defaultFamilyId = null,
        )

        assertEquals(listOf("family-twice"), rows.map { it.id })
        assertEquals(listOf("First copy"), rows.map { it.name })
    }

    @Test
    fun aFamilyWithABlankNameCarriesNoName() {
        val rows = policyFamilyRows(
            listOf(PrivacyPolicyFamilySummary(id = "family-unnamed", name = "   ")),
            defaultFamilyId = null,
        )

        assertNull(rows.single().name)
    }

    @Test
    fun namesSortWithoutRegardToTheDefaultLocaleAndTieOnId() {
        val previous = Locale.getDefault()
        Locale.setDefault(Locale("tr", "TR"))
        try {
            val rows = policyFamilyRows(
                listOf(
                    PrivacyPolicyFamilySummary(id = "family-b", name = "iy policy"),
                    PrivacyPolicyFamilySummary(id = "family-a", name = "Ix policy"),
                    PrivacyPolicyFamilySummary(id = "family-d", name = "Policy 2"),
                    PrivacyPolicyFamilySummary(id = "family-c", name = "Policy 10"),
                    PrivacyPolicyFamilySummary(id = "family-f", name = "same name"),
                    PrivacyPolicyFamilySummary(id = "family-e", name = "Same Name"),
                ),
                defaultFamilyId = null,
            )

            assertEquals(
                listOf("family-a", "family-b", "family-c", "family-d", "family-e", "family-f"),
                rows.map { it.id },
            )
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun theDefaultIsMarkedOnlyWhenTheOverviewNamesOne() {
        assertEquals(listOf(false, false, false), policyFamilyRows(families, null).map { it.isDefault })
        assertEquals(listOf(true, false, false), policyFamilyRows(families, " $defaultId ").map { it.isDefault })
    }

    @Test
    fun theDefaultMarkerFollowsASuccessfulOverviewAndSurvivesAFailedOne() {
        assertNull(defaultFamilyMarker(previous = null, overview = Result.failure(IllegalStateException("offline"))))
        assertEquals(defaultId, defaultFamilyMarker(previous = null, overview = Result.success(defaultId)))
        assertEquals(defaultId, defaultFamilyMarker(previous = defaultId, overview = Result.failure(IllegalStateException("offline"))))
        assertNull(defaultFamilyMarker(previous = defaultId, overview = Result.success(null)))
    }

    /* ── Screen ── */

    @Test
    fun everyLiveFamilyIsListedWithWhetherItIsUsed() {
        show(PoliciesListUiState(loading = false, policies = policyFamilyRows(families, defaultId)))

        compose.onNodeWithText("Everyday policy").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Default policy · In use").assertIsDisplayed()
        compose.onNodeWithText("Work updates").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("In use").assertIsDisplayed()
        compose.onNodeWithText("Family plans").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Not used yet").assertIsDisplayed()
        compose.onNodeWithText("Retired policy").assertDoesNotExist()
    }

    /** Once the access is known, a row says what uses its policy. */
    @Test
    fun aRowSaysHowManyLevelsAndConnectionsUseItsPolicy() {
        val rule = AccessGrantRule.answer(AccessSourceBoundary(AccessSourceMode.ALL, emptyList()), AccessAnswerRelease.reviewed(defaultId))
        val levels = listOf("Assistant", "Research").map { AccessLevelSummary(it, it, 1, listOf(rule), 0) }
        val own = AccessPrincipalSummary("desk", "Desk", "interactive", listOf(AccessGrantSummary("grant", "Desk", 1, listOf(rule), emptyList())))
        show(PoliciesListUiState(loading = false, policies = policyFamilyRows(families, defaultId, AccessOverview(listOf(own), emptyList(), levels = levels))))

        compose.onNodeWithText("Default policy · Used by 2 access levels and 1 connection").assertIsDisplayed()
        compose.onAllNodesWithText("Not used yet").assertCountEquals(2)
    }

    @Test
    fun onlyTheDefaultFamilyCarriesTheDefaultCaption() {
        show(PoliciesListUiState(loading = false, policies = policyFamilyRows(families, defaultId)))

        compose.onNode(hasClickAction() and hasText("Everyday policy") and hasText("Default policy", substring = true))
            .assertIsDisplayed()
        compose.onNode(hasClickAction() and hasText("Work updates") and hasText("Default policy", substring = true))
            .assertDoesNotExist()
    }

    @Test
    fun tappingARowOpensThatFamilyByIdAndName() {
        val opened = mutableListOf<Pair<String, String?>>()
        show(
            PoliciesListUiState(loading = false, policies = policyFamilyRows(families, defaultId)),
            onOpenPolicy = { id, name -> opened += id to name },
        )

        compose.onNodeWithText("Work updates").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("family-work" to "Work updates"), opened) }
    }

    @Test
    fun tappingANamelessRowOpensTheFamilyWithNoName() {
        val opened = mutableListOf<Pair<String, String?>>()
        val rows = policyFamilyRows(listOf(PrivacyPolicyFamilySummary(id = "family-unnamed", name = "")), null)
        show(PoliciesListUiState(loading = false, policies = rows), onOpenPolicy = { id, name -> opened += id to name })

        compose.onNodeWithText("Privacy policy").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("family-unnamed" to null), opened) }
    }

    @Test
    fun anEmptyGatewaySaysSoRatherThanShowingABlankPage() {
        show(PoliciesListUiState(loading = false))

        compose.onNodeWithText("No privacy policy exists yet").assertIsDisplayed()
    }

    @Test
    fun theLeadingActionReturnsToSettings() {
        var backs = 0
        show(PoliciesListUiState(loading = false), onBack = { backs += 1 })

        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, backs) }
    }

    @Test
    fun anUnreachableGatewayWithNothingCachedOffersARetry() {
        var retries = 0
        show(
            PoliciesListUiState(loading = false, error = IllegalStateException("offline")),
            onRetry = { retries += 1 },
        )

        compose.onNodeWithText("No privacy policy exists yet").assertDoesNotExist()
        compose.onNodeWithText("Retry").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, retries) }
    }

    /** A refresh that fails keeps what was already on screen and says so in one line. */
    @Test
    fun aFailedRefreshKeepsTheCachedRowsUnderABanner() {
        show(
            PoliciesListUiState(
                loading = false,
                policies = policyFamilyRows(families, defaultId),
                error = IllegalStateException("offline"),
            ),
        )

        compose.onNodeWithText("Refresh failed", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Everyday policy").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Retry").assertDoesNotExist()
    }

    @Test
    fun aRefreshOverCachedRowsDoesNotReplaceThemWithASpinner() {
        show(
            PoliciesListUiState(
                loading = false,
                refreshing = true,
                policies = policyFamilyRows(families, defaultId),
            ),
        )

        compose.onNodeWithText("Everyday policy").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aNewPolicyIsOfferedWhereTheGatewayTakesOne() {
        var creates = 0
        show(
            PoliciesListUiState(loading = false, editability = PrivacyPolicyEditability.ALLOWED),
            onCreate = { creates += 1 },
        )

        compose.onNodeWithContentDescription("New policy").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, creates) }
        compose.onNodeWithText(NEEDS_UPDATE).assertDoesNotExist()
    }

    @Test
    fun aGatewayThatTakesNoChangesFromPhonesSaysWhatToDo() {
        show(
            PoliciesListUiState(
                loading = false,
                policies = policyFamilyRows(families, defaultId),
                editability = PrivacyPolicyEditability.NEEDS_UPDATE,
            ),
        )

        compose.onNodeWithText(NEEDS_UPDATE).assertIsDisplayed()
        compose.onNodeWithContentDescription("New policy").assertDoesNotExist()
    }

    /** Until the gateway has said, the screen offers nothing and claims nothing. */
    @Test
    fun nothingIsClaimedBeforeTheGatewayHasSaid() {
        show(PoliciesListUiState(loading = false, policies = policyFamilyRows(families, defaultId)))

        compose.onNodeWithText(NEEDS_UPDATE).assertDoesNotExist()
        compose.onNodeWithContentDescription("New policy").assertDoesNotExist()
    }

    private fun show(
        state: PoliciesListUiState,
        onBack: () -> Unit = {},
        onRetry: () -> Unit = {},
        onOpenPolicy: (String, String?) -> Unit = { _, _ -> },
        onCreate: () -> Unit = {},
    ) {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                PoliciesListContent(
                    state = state,
                    onBack = onBack,
                    onOpenPolicy = onOpenPolicy,
                    onRetry = onRetry,
                    onCreate = onCreate,
                )
            }
        }
    }

    private companion object {
        const val NEEDS_UPDATE = "Update Omnesis on your gateway to change policies from this app."
    }
}
