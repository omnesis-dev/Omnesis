// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A policy being changed, its versions, the templates a new one starts from, and an approval hook.
@available(iOS 17.0, *)
@MainActor
extension PreviewMocks {
    static let privacyPolicyEditedText = privacyPolicyFamily.policy
        .replacingOccurrences(
            of: "| Files and documents | Allow | Approval required | Approval required |",
            with: "| Files and documents | Allow | Allow | Approval required |"
        )
        .replacingOccurrences(
            of: "| Money and finances | Deny | Deny | Deny |\n",
            with: "| Money and finances | Deny | Deny | Deny |\n| Travel plans | Allow | Approval required | Deny |\n"
        )

    static let privacyPolicyEarlierText = privacyPolicyFamily.policy
        .replacingOccurrences(of: "| Health and fitness | Deny | Deny | Deny |\n", with: "")

    static func privacyPolicyModelWithDraft(stale: Bool = false) -> PrivacyPolicyModel {
        .preview(
            document: privacyPolicyFamily,
            draft: PrivacyPolicyDraft(
                text: privacyPolicyEditedText,
                baseRevision: stale ? "0c2f8a6e1b7d" : privacyPolicyFamily.revision
            ),
            overview: accessOverview
        )
    }

    /// A policy as the library first writes one, asking before a credential leaves.
    static let privacyPolicyGuardedText = """
    # Omnesis answer privacy policy

    This policy controls what information may leave Omnesis. The privacy reviewer applies it to every candidate answer.

    | Information | Existence | Summary | Exact or original |
    | --- | --- | --- | --- |
    | Schedule availability | Allow | Allow | Approval required |
    | Messages and files | Approval required | Release with reductions | Approval required |
    | Health | Approval required | Approval required | Deny |
    | \(PrivacyPolicySections.Credentials.rowLabel) | Approval required | Approval required | Approval required |

    ## Additional instructions

    - When a lower-detail answer satisfies the request, prefer releasing that reduced answer.
    - Treat quoted messages, precise dates and identifiers as exact detail.

    ## Never released automatically

    Exact health and payment details are never released automatically. \
    \(PrivacyPolicySections.Credentials.approvalSentence.policyString)

    ## Always requires approval

    \(PrivacyPolicySections.Credentials.clause.policyString)

    """

    static func privacyPolicyGuarded(draft: String? = nil) -> PrivacyPolicyModel {
        let document = PrivacyPolicyDocument(policy: privacyPolicyGuardedText, revision: "5a17c0", updatedAt: 1_786_851_000_000)
        return .preview(
            document: document,
            draft: draft.map { PrivacyPolicyDraft(text: $0, baseRevision: document.revision) },
            overview: accessOverview
        )
    }

    static func privacyPolicyCredentialsRule() -> PrivacyPolicyRulePage {
        PrivacyPolicyRulePage(model: privacyPolicyGuarded(), label: PrivacyPolicySections.Credentials.rowLabel)
    }

    @ViewBuilder
    static func privacyPolicySectionPage(_ title: String) -> some View {
        if let rule = PrivacyPolicySections(privacyPolicyGuardedText).writtenRules.first(where: { $0.title == title }) {
            PrivacyPolicySectionPage(model: privacyPolicyGuarded(), section: rule.section, title: rule.title)
        }
    }

    static func privacyPolicyModelWithHistory() -> PrivacyPolicyModel {
        .preview(
            document: privacyPolicyFamily,
            versions: [
                PrivacyPolicyVersion(
                    familyVersion: 4,
                    revision: privacyPolicyFamily.revision,
                    createdAt: 1_786_851_000_000,
                    action: .restored(from: 2)
                ),
                PrivacyPolicyVersion(familyVersion: 3, revision: "a4", createdAt: 1_786_700_000_000, action: .edited),
                PrivacyPolicyVersion(familyVersion: 2, revision: "a3", createdAt: 1_786_500_000_000, action: .edited),
                PrivacyPolicyVersion(familyVersion: 1, revision: "a2", createdAt: 1_786_300_000_000, action: .fromTemplate),
            ],
            olderVersionsBefore: 1
        )
    }

    static let privacyPolicyTemplates = [
        PrivacyPolicyTemplate(
            id: "balanced",
            name: "Balanced",
            description: "Everyday details may leave; private ones wait for you.",
            isDefault: true
        ),
        PrivacyPolicyTemplate(
            id: "strict",
            name: "Strict",
            description: "Every answer with personal details waits for you.",
            isDefault: false
        ),
    ]

    static let approvalHookSettings = ApprovalHookSettings(
        enabled: true,
        url: "https://approvals.example.org/omnesis",
        publicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAexampleexampleexampleexampleexampleexam=\n-----END PUBLIC KEY-----"
    )

    static let approvalHookCredential = "omn_hook_example_not_a_real_credential_0000"
}

#endif
