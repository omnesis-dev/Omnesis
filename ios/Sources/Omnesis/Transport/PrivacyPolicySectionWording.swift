// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// How the parts of a policy are said to its owner, the same way on the iPhone and the Mac.

extension PrivacyPolicySections.Column {
    public var title: String {
        switch self {
        case .existence: String(localized: "Existence")
        case .summary: String(localized: "Summary")
        case .exact: String(localized: "Exact or original")
        }
    }

    public var note: String {
        switch self {
        case .existence: String(localized: "That there is something, and roughly when.")
        case .summary: String(localized: "The gist, without exact details.")
        case .exact: String(localized: "Exact details, quotes and files.")
        }
    }
}

extension PrivacyPolicySections.Decision {
    public var title: String {
        switch self {
        case .allow: String(localized: "Allow")
        case .reduce: String(localized: "Release with reductions")
        case .approve: String(localized: "Approval required")
        case .deny: String(localized: "Deny")
        }
    }

    public var note: String {
        switch self {
        case .allow: String(localized: "Released without asking you.")
        case .reduce: String(localized: "Released with the private details taken out or made general.")
        case .approve: String(localized: "Waits until you approve that one answer.")
        case .deny: String(localized: "Never released, and you aren’t asked.")
        }
    }
}

extension PrivacyPolicySections.Row {
    /// "Existence: Allow", a line for each level of detail.
    public var answers: [String] {
        PrivacyPolicySections.Column.allCases.map { "\($0.title): \(self[$0].title)" }
    }
}

extension PrivacyPolicySections {
    /// The written sections with what to call each, in the order they stand.
    public var writtenRules: [(section: Section, title: String)] {
        sections.enumerated().filter { !$0.element.isTable }.map { index, section in
            if let title = section.title, !title.isEmpty { return (section, title) }
            return (section, index == 0 ? String(localized: "Introduction") : String(localized: "More text"))
        }
    }
}

extension PrivacyPolicySections.Section {
    /// What the owner should know about credentials before changing these words.
    public var credentialNote: String? {
        if holdsCredentialClause {
            return String(localized: """
            Omnesis looks for the exact line that starts with “Credential release”. If you change or remove it, answers that \
            contain passwords, codes or keys are blocked, and you can’t approve them.
            """)
        }
        guard describesCredentials else { return nil }
        return String(localized: """
        This section describes what happens to passwords, codes and keys, but changing its words doesn’t change that. \
        Choose it under “What may leave”.
        """)
    }
}

/// What a policy means for passwords, codes and keys, which the gateway recognizes by itself.
public enum PrivacyPolicyCredentialWording {
    public static func standing(asks: Bool) -> String {
        asks
            ? String(localized: """
            Omnesis recognizes passwords, codes and keys itself. Every answer that contains one waits for your approval.
            """)
            : String(localized: """
            Omnesis recognizes passwords, codes and keys itself. Every answer that contains one is blocked, and you can’t \
            approve it.
            """)
    }

    public static func question(asks: Bool) -> String {
        asks
            ? String(localized: "Ask you about passwords, codes and keys?")
            : String(localized: "Block passwords, codes and keys?")
    }

    public static func consequence(asks: Bool) -> String {
        asks
            ? String(localized: """
            Answers that contain passwords, codes or keys will wait for your approval each time, instead of being blocked.
            """)
            : String(localized: """
            Answers that contain passwords, codes or keys will be blocked, and you won’t be able to approve them.
            """)
    }

    public static func action(asks: Bool) -> String {
        asks ? String(localized: "Ask every time") : String(localized: "Block them")
    }

    /// What an edit of a section did to the line the gateway looks for.
    public static func lineChange(asks: Bool) -> String {
        asks
            ? String(localized: "This section now has the exact line Omnesis looks for.")
            : String(localized: "This section no longer has the exact line Omnesis looks for.")
    }

    public static var together: String {
        String(localized: "The table and the written rules change together.")
    }

    public static var disagree: String {
        String(localized: "The table and the written rules say different things about passwords, codes and keys.")
    }

    public static var cannotAlign: String {
        String(localized: "Omnesis can’t change the written rules by itself here. Edit the policy as text.")
    }

    /// What saving would change about credentials, and whether the new text contradicts itself about them.
    public static func review(before: String, after: String) -> [String] {
        let policy = PrivacyPolicySections(after)
        let asks = policy.asksForCredentials
        return [
            PrivacyPolicySections.asksForCredentials(before.policyUnits) == asks ? nil : consequence(asks: asks),
            policy.credentialsAgree ? nil : disagree + " " + standing(asks: asks),
        ].compactMap { $0 }
    }
}
