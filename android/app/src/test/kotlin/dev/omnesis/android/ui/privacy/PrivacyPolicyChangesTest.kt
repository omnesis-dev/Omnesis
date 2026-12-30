// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.privacy.PrivacyPolicyChanges.Kind
import dev.omnesis.android.ui.privacy.PrivacyPolicyChanges.Rule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Runs on Android's own classes: the line comparison takes its words from Android's text rules. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PrivacyPolicyChangesTest {
    private val before = """
        What an assistant may learn.

        | Topic | Existence | Summary |
        | --- | --- | --- |
        | Files | Allow | Approval required |
        | Money | Deny | Deny |

        Credentials are never shared.
    """.trimIndent()

    private fun changes(old: String, new: String, of: String = before) = PrivacyPolicyChanges.between(of, of.replace(old, new))

    @Test fun aChangedRuleNamesOnlyTheDecisionsThatDiffer() {
        val found = changes("Allow | Approval required", "Allow | Allow")
        assertEquals(listOf(Rule(Kind.CHANGED, "Files", "Summary: Approval required → Allow")), found.rules)
        assertEquals(0 to 0, found.addedLines to found.removedLines)
        assertFalse(found.onlyMoved)
    }

    @Test fun aRemovedRuleIsListedWithWhatItDecided() =
        assertEquals(listOf(Rule(Kind.REMOVED, "Money", "Deny · Deny")), changes("| Money | Deny | Deny |\n", "").rules)

    @Test fun anAddedRuleIsListedWithWhatItDecides() = assertEquals(
        listOf(Rule(Kind.ADDED, "Travel", "Allow · Deny")),
        changes("| Money | Deny | Deny |\n", "| Money | Deny | Deny |\n| Travel | Allow | Deny |\n").rules,
    )

    @Test fun textOutsideTheTablesIsCounted() {
        val found = changes("never shared.", "shared once.\nOne more line.")
        assertTrue(found.rules.isEmpty())
        assertEquals(2 to 1, found.addedLines to found.removedLines)
    }

    @Test fun rulesOfOneNameAreComparedInOrder() {
        val twice = before.replace("| Money | Deny | Deny |", "| Files | Deny | Deny |")
        assertEquals(listOf(Rule(Kind.REMOVED, "Files", "Deny · Deny")), changes("| Files | Deny | Deny |\n", "", twice).rules)
    }

    @Test fun aMoveIsNeverReportedAsNoChange() {
        val found = changes(
            "| Files | Allow | Approval required |\n| Money | Deny | Deny |",
            "| Money | Deny | Deny |\n| Files | Allow | Approval required |",
        )
        assertTrue(found.rules.isEmpty())
        assertTrue(found.onlyMoved)
        assertFalse(changes("nothing", "nothing").onlyMoved)
    }
}
