// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Column
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Credentials
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Decision
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What `wire-fixtures/privacy-policy-sections.json` holds. */
@Serializable
internal class PolicySectionsFixture(val credentialWords: Map<String, String>, val policies: List<Policy>) {
    @Serializable
    class Splice(val at: Int, val remove: Int, val insert: String) {
        fun appliedTo(text: String) = text.replaceRange(at, at + remove, insert)
    }

    @Serializable
    data class Section(val kind: String, val title: String?, val preview: String, val start: Int, val bodyEnd: Int, val end: Int)

    @Serializable
    data class Row(val label: String, val existence: String, val summary: String, val exact: String)

    @Serializable
    data class Standing(val asks: Boolean, val agree: Boolean)

    @Serializable
    class Choice(val label: String, val column: String, val decision: String, val result: Splice?)

    @Serializable
    class Approval(val asks: Boolean, val result: Splice?)

    @Serializable
    class Typed(val section: Int, val typed: String, val result: Splice?)

    @Serializable
    class Policy(
        val name: String,
        val text: String,
        val sections: List<Section>,
        val rows: List<Row>?,
        val credentials: Standing,
        val decisions: List<Choice>,
        val credentialApproval: List<Approval>,
        val typed: List<Typed>,
    )

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        fun read(): PolicySectionsFixture = json.decodeFromString(
            serializer(), File("../core-transport/src/test/resources/wire-fixtures/privacy-policy-sections.json").readText(),
        )

        fun policy(name: String): String = read().policies.first { it.name == name }.text
    }
}

/** Every client reads and edits the same policies the same way; the portal's tests hold it to the same file. */
class PrivacyPolicySectionsTest {
    private val fixture = PolicySectionsFixture.read()

    private fun joined(policy: PrivacyPolicySections) = policy.sections.joinToString("") { it.text }

    @Test fun theCredentialWordsAreTheGateways() = assertEquals(
        fixture.credentialWords,
        mapOf(
            "rowLabel" to Credentials.ROW_LABEL,
            "heading" to Credentials.HEADING,
            "clause" to Credentials.CLAUSE,
            "legacyClause" to Credentials.LEGACY_CLAUSE,
            "denySentence" to Credentials.DENY_SENTENCE,
            "approvalSentence" to Credentials.APPROVAL_SENTENCE,
        ),
    )

    @Test fun readsEveryPolicyAsEveryClientDoes() = fixture.policies.forEach { expected ->
        val policy = PrivacyPolicySections(expected.text)
        assertEquals(expected.name, expected.text, joined(policy))
        assertEquals(
            expected.name, expected.sections,
            policy.sections.map {
                PolicySectionsFixture.Section(if (it.isTable) "table" else "text", it.title, it.preview, it.start, it.bodyEnd, it.end)
            },
        )
        assertEquals(
            expected.name, expected.rows,
            policy.rows?.map { PolicySectionsFixture.Row(it.label, it[Column.EXISTENCE].key, it[Column.SUMMARY].key, it[Column.EXACT].key) },
        )
        assertEquals(expected.name, expected.credentials, PolicySectionsFixture.Standing(policy.asksForCredentials, policy.credentialsAgree))
    }

    @Test fun editsEveryPolicyAsEveryClientDoes() = fixture.policies.forEach { expected ->
        val policy = PrivacyPolicySections(expected.text)
        expected.decisions.forEach { change ->
            val column = Column.entries.first { it.key == change.column }
            val decision = Decision.entries.first { it.key == change.decision }
            assertEquals(
                "${expected.name}: ${change.label} ${change.column} ${change.decision}",
                change.result?.appliedTo(expected.text), policy.setting(change.label, column, decision),
            )
        }
        expected.credentialApproval.forEach { change ->
            assertEquals(
                "${expected.name}: asks ${change.asks}",
                change.result?.appliedTo(expected.text), policy.settingCredentialApproval(change.asks),
            )
        }
        expected.typed.forEach { change ->
            assertEquals(
                "${expected.name}: section ${change.section}",
                change.result?.appliedTo(expected.text), replacePolicySection(expected.text, policy.sections[change.section], change.typed),
            )
        }
    }

    /** Repeatable texts made of the pieces a policy goes wrong on. */
    private fun hostileTexts(count: Int): List<String> {
        val table = "| Information | Existence | Summary | Exact or original |\n| --- | --- | --- | --- |\n"
        val pieces = listOf(
            "\n", "\r\n", "\r", "\n\n", " ", "\t", "# One\n", "## Two\r\n", "### \n", "#not\n", "```\n", "```js\n", "~~~~\n",
            "~~~\n", "words", "Cafe\u0301 🎧\n", "\u0301", "\u00A0\u2028", "|", table,
            "$table| Recipes | Allow | Deny | Deny |\n", "| Music |  allow | RELEASE WITH REDUCTIONS|Deny |\r\n",
            "| ${Credentials.ROW_LABEL} | Deny | Deny | Approval required |\n", "${Credentials.HEADING}\n",
            "${Credentials.CLAUSE}\n", Credentials.DENY_SENTENCE, Credentials.APPROVAL_SENTENCE,
        )
        val random = java.util.Random(7)
        return List(count) { List(random.nextInt(14)) { pieces[random.nextInt(pieces.size)] }.joinToString("") }
    }

    @Test fun anyTextComesBackAsItWasAndAChoiceChangesOnlyItsCell() {
        var tables = 0
        (fixture.policies.map { it.text } + hostileTexts(1500)).forEach { text ->
            val policy = PrivacyPolicySections(text)
            assertEquals(text, joined(policy))
            policy.sections.filterNot { it.isTable }.forEach { section ->
                assertEquals(text, replacePolicySection(text, section, section.body))
                // A field may turn every ending into a line feed.
                assertEquals(text, replacePolicySection(text, section, section.body.replace(Regex("\\r\\n?"), "\n")))
            }
            policy.rows.orEmpty().forEach { row -> tables += 1; assertChoicesStayInTheirCells(policy, row) }
        }
        assertTrue(tables > 20)
    }

    private fun assertChoicesStayInTheirCells(policy: PrivacyPolicySections, row: PrivacyPolicySections.Row) = Column.entries.forEach { column ->
        assertEquals(policy.text, policy.setting(row.label, column, row[column]))
        Decision.entries.filter { it != row[column] }.forEach { decision ->
            val next = policy.setting(row.label, column, decision) ?: return@forEach
            assertEquals(policy.text.replaceRange(row.cells.getValue(column), decision.words), next)
            val after = PrivacyPolicySections(next)
            assertEquals(decision, after.rows?.first { it.label == row.label }?.get(column))
            assertEquals(policy.asksForCredentials, after.asksForCredentials)
        }
    }

    @Test fun credentialsOfferOnlyWhatTheClauseAllows() {
        val policy = PrivacyPolicySections(PolicySectionsFixture.policy("guarded"))
        val row = policy.credentialsRow!!
        assertEquals(listOf(Decision.APPROVE, Decision.DENY), policy.choices(row, Column.EXACT))
        assertEquals(listOf(Decision.ALLOW, Decision.APPROVE, Decision.DENY), policy.choices(row, Column.EXISTENCE))
        assertNull(policy.setting(row.label, Column.EXACT, Decision.DENY))

        val blocked = PrivacyPolicySections(policy.settingCredentialApproval(false)!!)
        assertFalse(blocked.asksForCredentials)
        assertTrue(blocked.credentialsAgree)
        assertEquals(listOf(Decision.ALLOW, Decision.REDUCE, Decision.DENY), blocked.choices(blocked.credentialsRow!!, Column.SUMMARY))
    }

    @Test fun editingAwayTheClauseSaysSoAndOffersTheRest() {
        val policy = PrivacyPolicySections(PolicySectionsFixture.policy("guarded"))
        val section = policy.sections.first { it.holdsCredentialClause }
        val edit = editPolicySection(policy.text, section, "## Always requires approval\n\n- Ask me.")!!
        assertEquals(false, edit.asks)
        assertFalse(PrivacyPolicySections(edit.text).credentialsAgree)
        val together = PrivacyPolicySections(edit.together!!)
        assertTrue(together.credentialsAgree)
        assertTrue("- Ask me." in together.text)
    }

    @Test fun linesThatWereNotRetypedKeepTheirEndings() {
        assertEquals("a\r\nb\nnew\r\nc\rd", keepingLineEndings("a\r\nb\nc\rd", "a\nb\nnew\nc\nd"))
        assertEquals("a\r\nb", keepingLineEndings("a", "a\nb", document = "x\r\ny"))
    }

    @Test fun aSectionThePolicyNoLongerHoldsIsRefused() {
        val section = PrivacyPolicySections("# Mine\n\nWords.\n").sections.first()
        assertNull(editPolicySection("# Other\n\nWords.\n", section, "# Mine\n\nNew."))
        assertNull(editPolicySection("", section, "New."))
    }

    /** As long as a policy may be, and nothing but blank lines after the table. */
    @Test fun aVeryLongRunOfBlankLinesIsRead() {
        val text = PolicySectionsFixture.policy("only-a-table") + "\n".repeat(60_000)
        assertEquals(text, joined(PrivacyPolicySections(text)))
    }
}
