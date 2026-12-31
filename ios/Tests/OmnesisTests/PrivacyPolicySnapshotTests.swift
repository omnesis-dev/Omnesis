// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Changing a privacy policy: the editor, the review before saving, versions, a new policy, and the approval hook.
extension PreviewSnapshotTests {
    private func policyShot(_ view: some View, _ name: String, height: CGFloat = 900) {
        snapshot(view.environment(AppStore.preview()), name: name, size: CGSize(width: 393, height: height))
    }

    func testPolicyWithADraft() {
        policyShot(
            NavigationStack { PrivacyPolicyScreen(previewModel: PreviewMocks.privacyPolicyModelWithDraft()) },
            "111ul-policy-draft-waiting"
        )
    }

    func testPolicyOnAGatewayWithoutEditing() {
        policyShot(
            NavigationStack {
                PrivacyPolicyScreen(
                    previewModel: .preview(document: PreviewMocks.privacyPolicyFamily),
                    previewEditing: .needsUpdate
                )
            },
            "111um-policy-needs-update"
        )
        policyShot(
            NavigationStack {
                PoliciesListView(previewFamilies: PreviewMocks.privacyPolicyFamilies, previewEditing: .needsUpdate)
            },
            "111un-policies-list-needs-update",
            height: 700
        )
    }

    func testPolicyEditor() {
        policyShot(PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyModelWithDraft()), "111uo-policy-editor")
        policyShot(
            PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyModelWithDraft(stale: true)),
            "111up-policy-editor-changed-elsewhere"
        )
    }

    func testPolicyEditorBySection() {
        policyShot(
            PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyGuarded()),
            "111uo1-policy-editor-sections",
            height: 1300
        )
        policyShot(PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyGuarded(), asText: true), "111uo2-policy-editor-text")
        policyShot(
            PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyGuarded()).dynamicTypeSize(.accessibility3),
            "111uo3-policy-editor-sections-largest-text",
            height: 1800
        )
        let contradiction = PreviewMocks.privacyPolicyGuardedText
            .replacingOccurrences(of: PrivacyPolicySections.Credentials.clause.policyString, with: "- Ask me about credentials.")
        policyShot(
            PrivacyPolicyEditorSheet(model: PreviewMocks.privacyPolicyGuarded(draft: contradiction)),
            "111uo4-policy-editor-disagrees",
            height: 1000
        )
        policyShot(
            NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyGuarded(draft: contradiction)) },
            "111uo5-policy-review-credentials"
        )
    }

    func testPolicyRuleAndSection() {
        policyShot(
            NavigationStack { PrivacyPolicyRulePage(model: PreviewMocks.privacyPolicyGuarded(), label: "Health") },
            "111uo6-policy-rule",
            height: 1100
        )
        policyShot(NavigationStack { PreviewMocks.privacyPolicyCredentialsRule() }, "111uo7-policy-rule-credentials", height: 1100)
        policyShot(
            NavigationStack { PreviewMocks.privacyPolicySectionPage("Always requires approval") },
            "111uo8-policy-section",
            height: 700
        )
        policyShot(
            NavigationStack { PreviewMocks.privacyPolicyCredentialsRule() }.dynamicTypeSize(.accessibility3),
            "111uo9-policy-rule-largest-text",
            height: 1800
        )
    }

    func testPolicyReview() {
        policyShot(
            NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyModelWithDraft()) },
            "111uq-policy-review",
            height: 1200
        )
        policyShot(
            NavigationStack { PrivacyPolicyReviewView(previewModel: PreviewMocks.privacyPolicyModelWithDraft(stale: true)) },
            "111ur-policy-review-changed-elsewhere",
            height: 1200
        )
    }

    func testPolicyHistory() {
        let model = PreviewMocks.privacyPolicyModelWithHistory()
        policyShot(NavigationStack { PrivacyPolicyHistoryView(previewModel: model) }, "111us-policy-history", height: 600)
        policyShot(
            NavigationStack {
                PrivacyPolicyVersionView(previewModel: model, version: 1, previewText: PreviewMocks.privacyPolicyEarlierText)
            },
            "111ut-policy-version-text"
        )
        policyShot(
            NavigationStack {
                PrivacyPolicyVersionView(
                    previewModel: model,
                    version: 1,
                    previewText: PreviewMocks.privacyPolicyEarlierText,
                    changes: true
                )
            },
            "111uu-policy-version-changes",
            height: 600
        )
    }

    func testPolicyReplacedLineMarksWholeWords() {
        policyShot(
            PrivacyPolicyDiffView(
                before: "# Everyday policy\nApproval required: health, home.",
                after: "# Everyday policy\nAllowed when asked: wealth, home."
            )
            .padding(Theme.Spacing.md)
            .background(Theme.bgPrimary),
            "111uu-policy-replaced-line",
            height: 260
        )
    }

    func testPolicyCreate() {
        policyShot(
            PrivacyPolicyCreateSheet(previewName: "Travel desk", previewTemplates: PreviewMocks.privacyPolicyTemplates),
            "111uv-policy-create",
            height: 600
        )
        policyShot(
            PrivacyPolicyCreateSheet(
                previewName: "Household",
                previewTemplates: nil,
                failure: "A privacy policy with this name already exists."
            ),
            "111uw-policy-create-failed",
            height: 600
        )
    }

    func testApprovalHook() {
        func shot(_ model: ApprovalHookModel, _ name: String, height: CGFloat) {
            policyShot(NavigationStack { ApprovalHookView(previewModel: model) }, name, height: height)
        }
        let on = PreviewMocks.approvalHookSettings
        shot(.preview(.off), "111ux-approval-hook-off", height: 1200)
        shot(.preview(on), "111uy-approval-hook-on", height: 1000)
        shot(.preview(on, credential: PreviewMocks.approvalHookCredential), "111uz-approval-hook-credential", height: 900)
        shot(.preview(nil, unsupported: true), "111uza-approval-hook-unsupported", height: 400)
    }
}
