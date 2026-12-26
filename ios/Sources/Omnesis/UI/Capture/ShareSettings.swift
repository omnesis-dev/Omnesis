// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import SwiftUI

extension SettingsView {
    @ViewBuilder
    func shareSettingsLink(paired: Bool) -> some View {
        if paired, ShareAccess.current != nil {
            NavigationLink {
                ShareSettings()
            } label: {
                GroupedRow(title: String(localized: "Share sheet"), symbol: "square.and.arrow.down")
            }
        }
    }
}

struct ShareSettings: View {
    let access: ShareAccess?
    @State var settings: SharePreferences
    @State var entries: [ShareOutbox.Entry]
    @State private var working: String?
    @State private var unavailable = false
    @State private var removing: ShareOutbox.Entry?

    init(access: ShareAccess? = ShareAccess.current, entries: [ShareOutbox.Entry] = []) {
        self.access = access
        _entries = State(initialValue: entries)
        _settings = State(initialValue: (try? access?.preferences()) ?? SharePreferences())
    }

    var body: some View {
        Form {
            Section {
                Picker("Link enrichment", selection: $settings.policy) {
                    Text(String(localized: "Always enrich")).tag(SharePreferences.Policy.always)
                    Text(String(localized: "Ask each time")).tag(SharePreferences.Policy.ask)
                    Text(String(localized: "Never enrich")).tag(SharePreferences.Policy.never)
                }
                Picker("Include", selection: $settings.depth) {
                    Text(String(localized: "Metadata")).tag(SharePreferences.Depth.metadata)
                    Text(String(localized: "Full content")).tag(SharePreferences.Depth.full)
                }
            } header: { Text(String(localized: "Default for this iPhone")) } footer: {
                Text(String(localized: "When you change what to include, Omnesis remembers your choice for that site."))
            }
            .groupedRows()

            if !settings.rules.isEmpty {
                Section("Site preferences") {
                    ForEach(settings.rules.keys.sorted(), id: \.self) { host in
                        LabeledContent(host) {
                            Menu {
                                Button("Use default") {
                                    settings.rules[host] = nil
                                    settings.depths?[host] = nil
                                }
                                ForEach(ShareLinkChoice.allCases, id: \.self) { option in
                                    Button(option.label) {
                                        settings.rules[host] = option == .off ? .never : .always
                                        if settings.depths == nil { settings.depths = [:] }
                                        settings.depths?[host] = option == .off ? nil : option == .full ? .full : .metadata
                                    }
                                }
                            } label: {
                                Text(siteLabel(host))
                                    .frame(minHeight: Theme.tapTarget)
                            }
                        }
                    }
                }
                .groupedRows()
            }
            if unavailable {
                Label("Couldn’t update this iPhone. Check your pairing and try again.", systemImage: "exclamationmark.triangle")
            }
            Section {
                if entries.isEmpty {
                    Label("No recent shares", systemImage: "tray").foregroundStyle(.secondary)
                }
                ForEach(entries) { entry in
                    if entry.pending {
                        pending(entry)
                    } else {
                        NavigationLink {
                            ShareDetails(entry: entry)
                        } label: {
                            row(entry)
                        }
                    }
                }
            } header: { Text(String(localized: "Recent shares")) } footer: {
                Text(String(
                    localized: "Open Omnesis to retry. Recent shares and unsent files expire in 7 days. Saved notes stay on your gateway."
                ))
            }
            .groupedRows()
        }
        .groupedPage(startsWithHeading: true)
        .navigationTitle("Share sheet")
        .navigationBarTitleDisplayMode(.inline)
        .task { refresh() }
        .refreshable { refresh() }
        .onChange(of: settings) { _, value in
            do {
                try access?.save(value)
                unavailable = false
            } catch { unavailable = true }
        }
        .confirmationDialog(
            "Remove from this iPhone?",
            isPresented: Binding(
                get: { removing != nil },
                set: { if !$0 { removing = nil } }
            ),
            presenting: removing
        ) { entry in
            Button("Remove queued share", role: .destructive) {
                do {
                    try ShareAccess.outbox().remove(entry)
                    refresh()
                } catch { unavailable = true }
            }
        } message: { _ in
            Text(String(localized: "An upload already in progress can still reach the gateway. Check Notes to delete any saved copy."))
        }
    }

    private func siteLabel(_ host: String) -> String {
        switch settings.rules[host] {
        case .never: ShareLinkChoice.off.label
        case .ask: String(localized: "Ask each time")
        default: (settings.depths?[host] ?? settings.depth) == .full ? ShareLinkChoice.full.label : ShareLinkChoice.metadata.label
        }
    }

    private func row(_ entry: ShareOutbox.Entry) -> some View {
        HStack(spacing: 12) {
            Image(systemName: entry.pending ? "clock.arrow.circlepath" : "checkmark.circle")
                .foregroundStyle(entry.pending ? Theme.warning : Theme.accent)
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.pending ? "Queued on iPhone" : "Saved to gateway").font(.headline)
                Text(entry.created.formatted(date: .abbreviated, time: .shortened)).font(.footnote).foregroundStyle(.secondary)
                if entry.canSaveAsNew {
                    Text(String(localized: "The note may be full or deleted. You can keep this share in a new note.")).font(.footnote)
                } else if entry.refusal == 403 {
                    Text(String(localized: "Sharing requires admin access. Check this device’s permissions.")).font(.footnote)
                } else if entry.refusal == 404 {
                    Text(String(localized: "Update your gateway to accept shares.")).font(.footnote)
                } else if let code = entry.refusal {
                    Text(String(localized: "Upload refused (HTTP \(code.formatted(.number.grouping(.never)))).")).font(.footnote)
                }
            }
        }
    }

    private func pending(_ entry: ShareOutbox.Entry) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            row(entry)
            HStack {
                Button(entry.canSaveAsNew ? "Save as new note" : "Retry") { Task { await retry(entry) } }
                if working == entry.id { ProgressView() }
                Spacer()
                Button("Remove", role: .destructive) { removing = entry }
            }
            .disabled(working != nil)
            .buttonStyle(.borderless)
        }
    }

    private func retry(_ entry: ShareOutbox.Entry) async {
        guard let access, working == nil else { return }
        working = entry.id
        defer { working = nil }
        do {
            guard try access.read().shareOwner == entry.owner else { throw ShareError.ownerChanged }
            let outbox = try ShareAccess.outbox()
            let next = try await Task.detached(priority: .userInitiated) {
                try entry.canSaveAsNew ? outbox.saveAsNew(entry) : entry
            }.value
            try await ShareTransport(access: access).deliver(next, in: outbox)
            refresh()
        } catch {
            refresh()
            unavailable = true
        }
    }

    private func refresh() {
        guard let access else { return }
        do {
            guard let owner = try access.read().shareOwner else { throw ShareError.unavailable }
            entries = try ShareAccess.outbox().list(for: owner)
            unavailable = false
        } catch {
            entries = []
            unavailable = true
        }
    }
}

#if DEBUG
#Preview("Share settings") { NavigationStack { ShareSettings(access: nil, entries: PreviewMocks.shares) } }
#Preview("No shares") { NavigationStack { ShareSettings(access: nil) } }
#Preview("Receipt") {
    NavigationStack { ShareDetails(entry: PreviewMocks.shares[1], receipt: PreviewMocks.shareReceipt) }
}
#endif
#endif
