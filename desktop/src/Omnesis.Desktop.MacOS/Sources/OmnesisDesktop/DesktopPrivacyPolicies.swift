// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The privacy policy library: every policy, the default first, who each one reviews, and what
/// can be done with it — the same as the Policies tab of the web portal.
@MainActor @Observable
final class DesktopPrivacyPoliciesModel {
    var families: [DesktopPolicyFamily]
    /// Which access reviews under which policy; nil until read, or when it could not be.
    var access: DesktopPolicyAccess?
    var loaded: Bool
    var failure: String?

    init(families: [DesktopPolicyFamily] = [], access: DesktopPolicyAccess? = nil, loaded: Bool = false) {
        self.families = families
        self.access = access
        self.loaded = loaded
    }

    var listing: [DesktopPolicyFamily] {
        DesktopPolicyFamily.listing(families, defaultId: access?.defaultPolicyFamilyId)
    }

    func isDefault(_ family: DesktopPolicyFamily) -> Bool { family.id == access?.defaultPolicyFamilyId }

    /// Why `family` can't be deleted, or nil. Without the access overview nothing is known to be
    /// unused, so nothing is offered for deletion.
    func deletionBlocked(_ family: DesktopPolicyFamily, now: Date = Date()) -> String? {
        guard let access else { return "Omnesis couldn’t confirm that nothing uses this policy." }
        return access.deletionBlocked(family, now: Int64(now.timeIntervalSince1970 * 1000))
    }

    func detail(_ family: DesktopPolicyFamily, now: Date = Date()) -> String {
        let usage = access?.usageLine(family.id, now: Int64(now.timeIntervalSince1970 * 1000))
        let updated = DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: family.updatedAt), now: now).map { "updated \($0)" }
        return [usage, "version \(family.currentVersion)", updated].compactMap { $0 }.joined(separator: " · ")
    }

    func load(context: DesktopAPIContext) async {
        if failure != nil {
            failure = nil
            loaded = false
        }
        let client = DesktopPolicyClient(context: context)
        do {
            async let catalogue = client.families()
            async let overview = client.access()
            let next = try await catalogue
            let usage = try? await overview
            try context.check()
            families = next
            access = usage
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if families.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "Your privacy policies could not be loaded.") }
        }
        loaded = true
    }
}

/// The privacy policies reviewed answers are checked against.
struct DesktopPrivacyPoliciesView: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: DesktopPrivacyPoliciesModel
    @State private var opened: DesktopPolicyFamily?
    @State private var creating = false
    @State private var renaming: DesktopPolicyFamily?
    @State private var newName = ""
    @State private var copying: DesktopPolicyFamily?
    @State private var copyName = ""
    @State private var deleting: DesktopPolicyFamily?
    @State private var readAttempt: UInt64 = 0
    @StateObject private var actions = DesktopActionRunner()

    @MainActor init(model: DesktopPrivacyPoliciesModel? = nil) {
        _model = State(initialValue: model ?? DesktopPrivacyPoliciesModel())
    }

    var body: some View {
        DesktopPage(title: "Privacy policies",
                    subtitle: "Before an answer leaves your library, Omnesis checks it against the policy its assistant uses.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if model.loaded, model.failure == nil, !model.listing.isEmpty {
                Button { creating = true } label: { Label("New Policy", systemImage: "plus") }
                    .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("policies-new")
            }
        } content: {
            if let failure = actionFailure { DesktopInlineFailure(message: failure) }
            if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
                    .disabled(store.apiContext == nil)
            } else if !model.loaded {
                DesktopLoadingRows(count: 3)
            } else if model.listing.isEmpty {
                DesktopEmptyState(symbol: "hand.raised", title: "No privacy policies yet",
                                  message: "An assistant can receive reviewed answers only once a policy exists.") {
                    Button("New Policy") { creating = true }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("policies-new")
                }
            } else {
                DesktopRowList(items: model.listing) { family in row(family) }
                Text("A policy decides what may leave your library in an answer. An assistant’s access level names the policy it uses.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .desktopPage(item: $opened, onDismiss: reload) { family in
            DesktopPrivacyPolicyView(familyId: family.id, name: family.displayName).environment(store)
        }
        .desktopPage(isPresented: $creating, onDismiss: reload) { DesktopPolicyCreateView().environment(store) }
        .alert("Rename \(renaming?.displayName ?? "policy")", isPresented: presented($renaming)) {
            TextField("Name", text: $newName)
            Button("Save Name") { if let family = renaming { rename(family) } }
                .disabled(DesktopPolicyLimits.validName(newName) == nil || newName.trimmingCharacters(in: .whitespaces) == renaming?.name)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Renaming keeps this policy’s text, its history and every assistant that uses it.")
        }
        .alert("Make a copy of \(copying?.displayName ?? "this policy")", isPresented: presented($copying)) {
            TextField("Name", text: $copyName)
            Button("Make a Copy") { if let family = copying { copy(family) } }.disabled(DesktopPolicyLimits.validName(copyName) == nil)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The copy starts from this policy’s current version and changes independently. "
                + "Nothing uses it until you choose it for an assistant.")
        }
        .confirmationDialog("Delete \(deleting?.displayName ?? "this policy")?", isPresented: presented($deleting),
                            titleVisibility: .visible) {
            Button("Delete Policy", role: .destructive) { if let family = deleting { delete(family) } }
        } message: {
            Text("The policy leaves the library. Its version history and past audit records are kept.")
        }
        .task(id: [store.apiContextEpoch, readAttempt]) {
            guard let context = store.apiContext else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.load(context: context)
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
    }

    private func row(_ family: DesktopPolicyFamily) -> some View {
        let blocked = model.deletionBlocked(family)
        return DesktopListRow(
            title: family.displayName,
            detail: model.detail(family),
            art: DesktopIdentityArt(symbol: "hand.raised.fill"),
            action: { opened = family }
        ) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                if model.isDefault(family) { DesktopPolicyDefaultTag() }
                if actions.isWorking(family.id) { DesktopActivityIndicator().controlSize(.small) }
                DesktopRowMenu(label: "Actions for \(family.displayName)") { menu(family, blocked: blocked) }
                    .disabled(actions.isWorking(family.id))
            }
        }
        .contextMenu { menu(family, blocked: blocked) }
        .accessibilityIdentifier("policy-row-\(family.id)")
    }

    @ViewBuilder private func menu(_ family: DesktopPolicyFamily, blocked: String?) -> some View {
        Button("Open") { opened = family }
        Button("Rename…") { newName = family.name
            renaming = family
        }
        Button("Make a Copy…") { copyName = "\(family.displayName) copy"
            copying = family
        }
        if blocked == nil {
            Divider()
            Button("Delete…", role: .destructive) { deleting = family }
        }
    }

    private var actionFailure: String? {
        for (_, phase) in actions.phases { if case let .failed(message) = phase { return message } }
        return nil
    }

    private func presented<Item>(_ item: Binding<Item?>) -> Binding<Bool> {
        Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } })
    }

    private func reload() {
        guard let context = store.apiContext else { return }
        Task { await model.load(context: context) }
    }

    private func rename(_ family: DesktopPolicyFamily) {
        guard let context = store.apiContext, let name = DesktopPolicyLimits.validName(newName) else { return }
        clearFailures()
        actions.run(family.id) {
            do { try await DesktopPolicyClient(context: context).rename(family.id, to: name) }
            catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be renamed.") }
            await model.load(context: context)
        }
    }

    private func copy(_ family: DesktopPolicyFamily) {
        guard let context = store.apiContext, let name = DesktopPolicyLimits.validName(copyName) else { return }
        clearFailures()
        actions.run(family.id) {
            let created: DesktopPolicyDocument
            do { created = try await DesktopPolicyClient(context: context).fork(family.id, name: name) }
            catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be copied.") }
            await model.load(context: context)
            if let id = created.familyId, let copy = model.families.first(where: { $0.id == id }) { opened = copy }
        }
    }

    private func delete(_ family: DesktopPolicyFamily) {
        guard let context = store.apiContext else { return }
        clearFailures()
        actions.run(family.id) {
            defer { Task { await model.load(context: context) } }
            do { try await DesktopPolicyClient(context: context).delete(family.id) }
            catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be deleted.") }
        }
    }

    private func clearFailures() {
        for key in actions.phases.keys { if case .failed = actions.phase(key) { actions.clear(key) } }
    }
}

/// The marker on the library's default policy: the one a new access level starts with.
struct DesktopPolicyDefaultTag: View {
    var body: some View {
        Text("Default").font(DesktopDesignTokens.Typography.caption.weight(.semibold))
            .foregroundStyle(DesktopTheme.accent)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(DesktopTheme.accent.opacity(0.12), in: Capsule())
            .help("A new access level starts with this policy")
            .accessibilityLabel("Default policy")
    }
}
