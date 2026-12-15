// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The access levels and assistants that review answers under one policy: the reach of a change.
struct DesktopPolicyAffectedList: View {
    @Environment(DesktopStore.self) private var store
    let affected: DesktopPolicyAccess.Affected

    var body: some View {
        if affected.isEmpty {
            Text("No assistant or access level uses this policy.")
                .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("policy-unused")
        } else {
            DesktopRowGroup {
                ForEach(Array(affected.levels.enumerated()), id: \.element.id) { index, level in
                    if index > 0 { DesktopRowSeparator() }
                    DesktopListRow(
                        title: level.name,
                        detail: Self.levelDetail(level),
                        art: DesktopIdentityArt(symbol: "person.badge.key.fill"),
                        action: { store.destination = level.connections.isEmpty && !level.devices.isEmpty ? .devices : .assistants }
                    )
                }
                ForEach(Array(affected.connections.enumerated()), id: \.element.id) { index, connection in
                    if index > 0 || !affected.levels.isEmpty { DesktopRowSeparator() }
                    DesktopListRow(title: connection.name, detail: "Assistant",
                                   art: DesktopIdentityArt(symbol: "link"), action: { store.destination = .assistants })
                }
            }
            .accessibilityIdentifier("policy-affected")
        }
    }

    static func levelDetail(_ level: DesktopPolicyAccess.Affected.AffectedLevel) -> String {
        let users = (level.connections + level.devices).map(\.name)
        return users.isEmpty ? "Access level · no assistant uses it yet" : "Access level · " + users.joined(separator: ", ")
    }
}

/// The row that opens the policy a review ran under, when the record names one.
struct DesktopReviewedUnderRow: View {
    @Environment(DesktopStore.self) private var store
    let familyId: String?
    let name: String?
    @State private var opened = false

    var body: some View {
        if let id = familyId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty {
            let named = name?.trimmingCharacters(in: .whitespacesAndNewlines)
            DesktopRowGroup {
                DesktopListRow(
                    title: named.flatMap { $0.isEmpty ? nil : "Reviewed under \($0)" } ?? "See the policy it was reviewed under",
                    detail: "The privacy policy this answer was checked against",
                    art: DesktopIdentityArt(symbol: "hand.raised.fill"),
                    action: { opened = true }
                )
            }
            .accessibilityIdentifier("reviewed-under")
            .desktopPage(isPresented: $opened) {
                DesktopPrivacyPolicyView(familyId: id, name: named.flatMap { $0.isEmpty ? nil : $0 } ?? "Privacy policy").environment(store)
            }
        }
    }
}

/// A choice of privacy policy for an access level or assistant that releases reviewed answers:
/// every policy in the library by name, the default marked. Pass the overview's policies and its
/// default; `selection` is a policy id. A selection no listed policy has (none chosen yet, or a
/// policy since deleted) shows as "Choose a policy" until another is picked.
struct DesktopPrivacyPolicyPicker: View {
    var title = "Privacy policy"
    let policies: [AccessPolicyFamilySummary]
    let defaultPolicyFamilyId: String?
    @Binding var selection: String

    var body: some View {
        Picker(title, selection: $selection) {
            if !policies.contains(where: { $0.id == selection }) { Text("Choose a policy").tag(selection) }
            ForEach(Self.ordered(policies, defaultId: defaultPolicyFamilyId)) { policy in
                Text(Self.label(policy, defaultId: defaultPolicyFamilyId)).tag(policy.id)
            }
        }
        .pickerStyle(.menu)
        .buttonStyle(.borderless)
        .accessibilityIdentifier("privacy-policy-picker")
    }

    static func label(_ policy: AccessPolicyFamilySummary, defaultId: String?) -> String {
        guard policy.id == defaultId,
              policy.name.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare("Default") != .orderedSame
        else { return policy.name }
        return "\(policy.name) (default)"
    }

    /// The default first, then by name.
    static func ordered(_ policies: [AccessPolicyFamilySummary], defaultId: String?) -> [AccessPolicyFamilySummary] {
        policies.sorted { lhs, rhs in
            if let defaultId, (lhs.id == defaultId) != (rhs.id == defaultId) { return lhs.id == defaultId }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
    }
}
