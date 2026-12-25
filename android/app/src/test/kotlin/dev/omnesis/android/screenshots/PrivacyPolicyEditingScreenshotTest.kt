// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import dev.omnesis.android.ui.privacy.PolicyNotice
import dev.omnesis.android.ui.privacy.PolicyMessage
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessAnswerRelease
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AccessGrantRule
import dev.omnesis.android.transport.dto.AccessLevelDevice
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessSourceBoundary
import dev.omnesis.android.transport.dto.AccessSourceMode
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import dev.omnesis.android.ui.privacy.ApprovalHookActions
import dev.omnesis.android.ui.privacy.ApprovalHookContent
import dev.omnesis.android.ui.privacy.ApprovalHookForm
import dev.omnesis.android.ui.privacy.ApprovalHookUiState
import dev.omnesis.android.ui.privacy.OpenedPolicyVersion
import dev.omnesis.android.ui.privacy.PolicyRulePage
import dev.omnesis.android.ui.privacy.PolicySectionPage
import dev.omnesis.android.ui.privacy.PolicySectionsFixture
import dev.omnesis.android.ui.privacy.PrivacyPolicyActions
import dev.omnesis.android.ui.privacy.PrivacyPolicyContent
import dev.omnesis.android.ui.privacy.PrivacyPolicyCreateContent
import dev.omnesis.android.ui.privacy.PrivacyPolicyCreateUiState
import dev.omnesis.android.ui.privacy.PrivacyPolicyDraft
import dev.omnesis.android.ui.privacy.PrivacyPolicyEditability
import dev.omnesis.android.ui.privacy.PrivacyPolicyEditor
import dev.omnesis.android.ui.privacy.PrivacyPolicyPage
import dev.omnesis.android.ui.privacy.PrivacyPolicySections
import dev.omnesis.android.ui.privacy.PrivacyPolicyUiState
import dev.omnesis.android.ui.privacy.PrivacyPolicyVersionPage
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.TimeZone

/** Changing a policy, its versions, a new one, and the approval hook, in both themes. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PrivacyPolicyEditingScreenshotTest {
    private val zone = TimeZone.getDefault()

    @Before fun fixTheClock() = TimeZone.setDefault(TimeZone.getTimeZone("UTC"))

    @After fun restoreTheClock() = TimeZone.setDefault(zone)

    private val saved = """
        # Everyday policy

        Omnesis may share short summaries of my notes and calendar.

        ## Never share
        | Topic | Existence | Summary | Exact details |
        | --- | --- | --- | --- |
        | Calendar | Allow | Allow | Approval required |
        | Health | Approval required | Deny | Deny |
        | Money | Allow | Approval required | Deny |

        - Exact dates and places
        - Names of people outside my household
        - Amounts of money

        ## Ask me first
        - Anything about health
    """.trimIndent()

    private val edited = saved
        .replace("- Exact dates and places", "- Exact dates, times and places")
        .replace("- Amounts of money", "- Amounts of money\n- Account names")
        .replace("| Calendar | Allow | Allow | Approval required |", "| Calendar | Allow | Allow | Allow |\n| Travel | Allow | Approval required | Deny |")
        .replace("| Health | Approval required | Deny | Deny |\n", "")

    private val reading = PrivacyPolicyUiState(
        loading = false,
        familyId = "family-everyday",
        familyName = "Everyday policy",
        policy = PrivacyPolicyDocument(policy = saved, revision = "r2"),
        editability = PrivacyPolicyEditability.ALLOWED,
    )
    private val drafted = reading.copy(draft = PrivacyPolicyDraft(edited, "r2"))
    private val staleDraft = reading.copy(draft = PrivacyPolicyDraft(edited, "r1"))

    private val overview = AccessOverview(
        principals = emptyList(),
        sources = emptyList(),
        levels = listOf(
            level("assistant", "Assistant", listOf(AccessLevelDevice("device-1", "Kitchen helper", "integration"))),
            level("research", "Research"),
        ),
    )

    private fun level(id: String, name: String, devices: List<AccessLevelDevice> = emptyList()) = AccessLevelSummary(
        id = id,
        name = name,
        revision = 1,
        rules = listOf(
            AccessGrantRule(
                AccessCapability.ANSWER,
                AccessSourceBoundary(AccessSourceMode.ALL, emptyList()),
                AccessAnswerRelease.reviewed("family-everyday"),
            ),
        ),
        connectionCount = 0,
        devices = devices,
    )

    private val versions = reading.copy(
        page = PrivacyPolicyPage.HISTORY,
        versions = listOf(
            PrivacyPolicyVersion(5, "r2", 1_782_000_000_000, "edit"),
            PrivacyPolicyVersion(4, "r1", 1_781_900_000_000, "restore", restoredFromVersion = 2),
            PrivacyPolicyVersion(3, "r0", 1_781_500_000_000, "edit"),
        ),
        olderVersionsBefore = 3,
    )
    private val opened = reading.copy(
        page = PrivacyPolicyPage.VERSION,
        opened = OpenedPolicyVersion(3, saved.replace("- Amounts of money", "- Salaries")),
    )

    private val creating = PrivacyPolicyCreateUiState(
        name = "Evenings",
        templates = listOf(
            PrivacyPolicyTemplate("balanced", "Balanced", "Shares useful summaries and holds back exact details.", isDefault = true),
            PrivacyPolicyTemplate("strict", "Strict", "Holds everything personal for your approval."),
        ),
        templateId = "balanced",
    )

    private val hookOff = ApprovalHookUiState(loading = false).showing(ApprovalHookSettings(enabled = false))
    private val hookOn = ApprovalHookUiState(loading = false).showing(
        ApprovalHookSettings(
            enabled = true,
            url = "https://approvals.example.org/omnesis",
            publicKey = "-----BEGIN PUBLIC KEY-----\nEXAMPLE\n-----END PUBLIC KEY-----",
        ),
    )

    /** Captures [content] once per theme. */
    private fun capture(name: String, fontScale: Float = 1f, content: @Composable () -> Unit) {
        listOf(false to "light", true to "dark").forEach { (dark, theme) ->
            captureRoboImage(filePath = "src/test/roborazzi/${name}_$theme.png") {
                CompositionLocalProvider(
                    LocalInspectionMode provides true,
                    LocalDensity provides Density(LocalDensity.current.density, fontScale),
                ) {
                    OmnesisTheme(darkTheme = dark, content = content)
                }
            }
        }
    }

    private fun policy(name: String, state: PrivacyPolicyUiState, fontScale: Float = 1f) =
        capture(name, fontScale) { PrivacyPolicyContent(state, PrivacyPolicyActions()) }

    private fun hook(name: String, state: ApprovalHookUiState) =
        capture(name) { ApprovalHookContent(state, ApprovalHookActions()) }

    @Test fun draftWaiting() = policy("privacy_policy_draft_waiting", drafted)

    @Test fun needsUpdate() =
        policy("privacy_policy_needs_update", reading.copy(editability = PrivacyPolicyEditability.NEEDS_UPDATE))

    @Test fun editor() = policy("privacy_policy_editor", drafted.copy(page = PrivacyPolicyPage.EDIT))

    @Test fun editorOverNewerText() =
        policy("privacy_policy_editor_stale", staleDraft.copy(page = PrivacyPolicyPage.EDIT))

    private val guarded = reading.copy(
        policy = PrivacyPolicyDocument(policy = PolicySectionsFixture.policy("guarded"), revision = "r2"), page = PrivacyPolicyPage.EDIT,
    )
    private val guardedText = PrivacyPolicySections(guarded.editedText)
    private val promises = guarded.copy(
        draft = PrivacyPolicyDraft(guarded.editedText.replace(PrivacyPolicySections.Credentials.CLAUSE, "- Ask me first."), "r2"),
    )

    /** Tall enough for the whole list. */
    @Test @Config(qualifiers = "w411dp-h2600dp-xxhdpi") fun editorBySection() = policy("privacy_policy_sections", guarded)

    @Test fun editorThatDisagrees() = policy("privacy_policy_sections_disagree", promises)

    @Test fun editorAtTheLargestText() = policy("privacy_policy_sections_large_text", promises, fontScale = 2f)

    @Test fun editorAsText() = capture("privacy_policy_sections_as_text") {
        PrivacyPolicyEditor(guarded, PrivacyPolicyActions(), startAsText = true)
    }

    @Test @Config(qualifiers = "w411dp-h1300dp-xxhdpi") fun rule() = capture("privacy_policy_rule") {
        PolicyRulePage(guarded.editedText, guardedText.rows!!.first { !it.isCredentials }.label, {}) {}
    }

    @Test @Config(qualifiers = "w411dp-h1300dp-xxhdpi") fun credentialsRule() = capture("privacy_policy_rule_credentials") {
        PolicyRulePage(guarded.editedText, PrivacyPolicySections.Credentials.ROW_LABEL, {}) {}
    }

    @Test fun credentialsRuleAtTheLargestText() = capture("privacy_policy_rule_large_text", fontScale = 2f) {
        PolicyRulePage(guarded.editedText, PrivacyPolicySections.Credentials.ROW_LABEL, {}) {}
    }

    @Test fun section() = capture("privacy_policy_section") {
        PolicySectionPage(guarded.editedText, guardedText.sections.first { it.holdsCredentialClause }, {}) {}
    }

    @Test fun reviewOfCredentials() = policy(
        "privacy_policy_review_credentials",
        promises.copy(page = PrivacyPolicyPage.REVIEW, overview = overview),
    )

    @Test fun review() =
        policy("privacy_policy_review", drafted.copy(page = PrivacyPolicyPage.REVIEW, overview = overview))

    @Test fun reviewOverNewerText() =
        policy("privacy_policy_review_stale", staleDraft.copy(page = PrivacyPolicyPage.REVIEW, overview = overview))

    @Test fun reviewWithoutAccess() =
        policy("privacy_policy_review_access_failed", drafted.copy(page = PrivacyPolicyPage.REVIEW))

    @Test fun history() = policy("privacy_policy_history", versions)

    @Test fun versionText() = policy("privacy_policy_version", opened)

    @Test fun versionChanges() = capture("privacy_policy_version_changes") {
        PrivacyPolicyVersionPage(opened, PrivacyPolicyActions(), startOnChanges = true)
    }

    @Test fun create() = capture("privacy_policy_create") { PrivacyPolicyCreateContent(creating, onClose = {}) }

    @Test fun createWithoutTemplates() = capture("privacy_policy_create_failed") {
        PrivacyPolicyCreateContent(PrivacyPolicyCreateUiState(templatesFailed = true), onClose = {})
    }

    @Test fun hookOff() = hook(
        "approval_hook_off",
        hookOff.copy(form = ApprovalHookForm(url = "https://approvals.example.org/omnesis")),
    )

    @Test fun hookOn() = hook("approval_hook_on", hookOn)

    @Test @Config(qualifiers = "w411dp-h1200dp-xxhdpi") fun hookRefused() = hook("approval_hook_refused", hookOn.copy(
        editing = true, form = ApprovalHookForm(url = "https://approvals.example.org/omnesis", signed = false, trusted = true),
        notice = PolicyNotice(PolicyMessage.Gateway("The service did not answer."), failed = true),
    ))

    @Test fun hookCredential() = hook("approval_hook_credential", hookOn.copy(credential = "example-credential-shown-once"))

    @Test fun hookUnsupported() = hook("approval_hook_unsupported", ApprovalHookUiState(loading = false, unsupported = true))

    @Test fun hookWithoutHttps() = hook(
        "approval_hook_https_required",
        ApprovalHookUiState(loading = false, error = GatewayException.ServerError(400, "HTTPS required", "HTTPS_REQUIRED")),
    )
}
