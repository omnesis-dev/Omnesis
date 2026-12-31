// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// Ends a device's place in the library for good: what that affects, then the owner's choice about
/// what the device collected.
@MainActor
enum DesktopDeviceLeaving {
    /// The sources the device collects. Nil when the library no longer knows the device, and from a
    /// library of a version that cannot say.
    static func impact(of id: String, context: DesktopAPIContext) async throws -> DeviceForgetImpact? {
        do { return try await context.perform { try await $0.admin.forgetDeviceImpact(id: id) } }
        catch let error where unknown(error) { return nil }
    }

    /// Settles the device with the library, unless an earlier attempt already did.
    static func forget(_ id: String, impact: DeviceForgetImpact?, data: DeviceForgetData, context: DesktopAPIContext) async throws {
        do {
            if let impact {
                try await context.perform {
                    try await $0.admin.forgetDevice(id: id, data: impact.offersDeletion ? data : .keep, impactFingerprint: impact.fingerprint)
                }
            } else {
                try await context.perform { try await $0.admin.forgetDevice(id: id) }
            }
        } catch let error where unknown(error) {}
    }

    /// The device's sources changed after its owner read about them.
    static func impactChanged(_ error: Error) -> Bool {
        (error as? GatewayClient.Error)?.gatewayCode == "DEVICE_FORGET_IMPACT_CHANGED"
    }

    private static func unknown(_ error: Error) -> Bool {
        switch error as? GatewayClient.Error {
        case .notFound, .serverError(404, _): return true
        default: break
        }
        if case .refusal(404, _, _)? = error as? DesktopAPIError { return true }
        return false
    }
}

extension DeviceForgetImpact {
    /// Whether choosing to delete would remove anything. What other computers collected too, or was kept
    /// from before, stays whatever is chosen.
    var offersDeletion: Bool {
        sources.contains { $0.deleteScope != "none" }
    }
}

/// One source of a leaving device, with what becomes of it.
struct DesktopLeavingSource: Identifiable {
    let id: String
    let type: String
    let note: String?

    /// `account` is the account it reads, in the owner's words.
    init(_ source: DeviceForgetImpact.Source, account: String?) {
        id = source.id
        type = source.type
        let fate = source.otherDeviceCount > 0 ? "Your other computers keep collecting it"
            : source.deleteScope == "none" ? "What’s in your library stays" : nil
        let parts = [account, fate].compactMap(\.self)
        note = parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// The sources a device collects, and the choice about what it collected.
struct DesktopDeviceHistoryChoice: View {
    /// The device, inside a sentence.
    let device: String
    let impact: DeviceForgetImpact
    @Binding var data: DeviceForgetData
    /// What the options and the note that replaces them are named after.
    let identifier: String
    var disabled = false
    @Environment(DesktopStore.self) private var store

    var body: some View {
        DesktopSection(title: "Sources \(device) collects") {
            DesktopRowList(items: impact.sources.map { source in
                DesktopLeavingSource(source, account: store.sources.first { $0.id == source.id }.flatMap(store.sourceAccount))
            }) { source in
                let identity = store.sourceIdentity(source.id, sourceType: source.type)
                DesktopListRow(title: identity.name, detail: source.note, art: identity.art)
            }
        }
        if impact.offersDeletion {
            DesktopSection(
                title: "What happens to what it collected?",
                footnote: "Your other computers keep collecting. Your original mail, messages and files are not touched."
            ) {
                DesktopRowGroup {
                    option(.keep, detail: "Keep what \(device) already collected searchable.")
                    DesktopRowSeparator()
                    option(.delete, detail: "Remove what only \(device) collected from your library.")
                }
            }
        } else {
            DesktopStatusCard(
                kind: .off,
                title: "What it collected stays in your library",
                message: "Other computers collected it too, or it was kept from before. To delete it, remove the source in Sources."
            ).accessibilityIdentifier(identifier + "-stays")
        }
    }

    private func option(_ choice: DeviceForgetData, detail: String) -> some View {
        let selected = data == choice
        return Button { data = choice } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                DesktopRadioMark(selected: selected)
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice == .keep ? "Keep it" : "Delete it").font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .foregroundStyle(choice == .delete && selected ? DesktopTheme.danger : DesktopTheme.ink)
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(disabled)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(identifier + "-" + choice.rawValue)
    }
}

/// Removing or forgetting a device that collected: its sources and the choice about what it collected.
struct DesktopLeavingDeviceView: View {
    let device: DesktopDeviceRow
    let farewell: DesktopDeviceFarewell
    @State var impact: DeviceForgetImpact
    /// Reads the library's devices again once this one is gone.
    let finished: @MainActor () -> Void
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var data = DeviceForgetData.keep
    @State private var working = false
    @State private var failure: String?
    @State private var confirming = false

    private var deletes: Bool { data == .delete && impact.offersDeletion }

    private var verb: String { farewell == .remove ? "Remove" : "Forget" }

    private var subtitle: String {
        if farewell == .remove { return "It stops reaching your library right away and leaves your devices for good." }
        return "It leaves your devices for good." + (impact.offersDeletion ? " Choose what happens to what it collected." : "")
    }

    var body: some View {
        DesktopPage(
            title: "\(verb) \(device.name)",
            subtitle: subtitle,
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if let failure { DesktopInlineFailure(message: failure).accessibilityIdentifier("device-remove-failure") }
            DesktopDeviceHistoryChoice(device: device.name, impact: impact, data: $data, identifier: "device-remove-data", disabled: working)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Spacer()
                if working { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
                Button("Cancel") { dismiss() }
                    .buttonStyle(DesktopButtonStyle()).disabled(working)
                    .accessibilityIdentifier("device-remove-cancel")
                Button(working ? (farewell == .remove ? "Removing…" : "Forgetting…") : deletes ? "\(verb) and Delete…" : verb, role: .destructive) {
                    if deletes { confirming = true } else { leave() }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(working)
                .accessibilityIdentifier("device-remove-confirm")
            }
        }
        .confirmationDialog("\(verb) \(device.name) and delete what it collected?", isPresented: $confirming, titleVisibility: .visible) {
            Button("\(verb) and Delete", role: .destructive) { leave() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("What only \(device.name) collected is removed from your library. Your original mail, messages and files are not touched.")
        }
    }

    private func leave() {
        guard !working, let context = store.apiContext else { return }
        working = true
        failure = nil
        Task {
            defer { working = false }
            do {
                try await DesktopDeviceLeaving.forget(device.id, impact: impact, data: data, context: context)
                finished()
                dismiss()
            } catch let error where DesktopDeviceLeaving.impactChanged(error) {
                data = .keep
                failure = "The sources on \(device.name) changed. Review them and choose again."
                // The next attempt is refused the same way until the list can be read.
                if let next = try? await DesktopDeviceLeaving.impact(of: device.id, context: context) { impact = next }
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopDevicesModel.failure(error, fallback: "\(device.name) could not be \(farewell == .remove ? "removed" : "forgotten"). Try again.")
            }
        }
    }
}
