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
