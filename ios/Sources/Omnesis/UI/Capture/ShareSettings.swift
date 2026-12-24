// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import QuickLook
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
                    Text(String(localized: "Full text")).tag(SharePreferences.Depth.full)
                }
            } header: { Text(String(localized: "Default for this iPhone")) } footer: {
                Text(String(localized: """
                You can change each link before saving. Enrichment reveals the link and your gateway’s IP address to the site. \
                Full text can include articles and captions.
                """))
            }
            .groupedRows()

            if !settings.rules.isEmpty {
                Section("Site preferences") {
                    ForEach(settings.rules.keys.sorted(), id: \.self) { host in
                        Picker(host, selection: $settings.rules[host]) {
                            Text(String(localized: "Use default")).tag(SharePreferences.Policy?.none)
                            Text(String(localized: "Always enrich")).tag(Optional(SharePreferences.Policy.always))
                            Text(String(localized: "Ask each time")).tag(Optional(SharePreferences.Policy.ask))
                            Text(String(localized: "Never enrich")).tag(Optional(SharePreferences.Policy.never))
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

struct ShareDetails: View {
    let entry: ShareOutbox.Entry
    @State var receipt: ShareReceipt?
    @State private var error: Error?
    @State private var original: URL?
    @State private var progress = false
    @State private var confirm: Int?
    @State private var revision = 0

    var body: some View {
        List {
            if let error {
                GatewayErrorView(context: "load shared items", error: error) {
                    revision += 1
                }.frame(minHeight: GatewayErrorView.minScrollHeight)
            } else if let receipt {
                ForEach(Array((receipt.items ?? []).enumerated()), id: \.offset) { index, item in
                    Section {
                        Label(item.name, systemImage: item.kind == "url" ? "link" : "doc.text").font(.headline)
                        if let words = item.text, !words.isEmpty {
                            Text(verbatim: words).textSelection(.enabled)
                        }
                        if let target = item.url.flatMap(SharePart.webLink) {
                            if let time = item.offsetSeconds {
                                Label(SharePreviewDetails.marker(time), systemImage: "timer")
                            }
                            Link("Open link", destination: target)
                            Button("Enrich this link") { confirm = index }.disabled(progress || item.status == "pending")
                        }
                        if item.hasOriginal == true {
                            Button("View original") { Task { await show(item, at: index) } }.disabled(progress)
                        }
                    } header: {
                        Text(Self.label(item.status))
                    }
                    .groupedRows()
                }
            } else {
                ProgressView("Loading shared items…")
            }
        }
        .groupedPage(startsWithHeading: true)
        .navigationTitle("Shared items")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($original)
        .onChange(of: original) { old, _ in
            if let old { try? FileManager.default.removeItem(at: old) }
        }
        .onDisappear {
            if let original { try? FileManager.default.removeItem(at: original) }
        }
        .confirmationDialog(
            "Visit this website?",
            isPresented: Binding(
                get: { confirm != nil },
                set: { if !$0 { confirm = nil } }
            ),
            presenting: confirm
        ) { index in
            Button("Metadata only") { Task { await enrich(index, depth: .metadata) } }
            Button("Full text") { Task { await enrich(index, depth: .full) } }
        } message: { _ in
            Text(String(localized: "The website will see the link and your gateway’s IP address."))
        }
        .task(id: revision) {
            if receipt != nil, revision == 0 { return }
            error = nil
            do {
                repeat {
                    let result = try await client().receipt(entry)
                    self.receipt = result
                    if result.status != "pending" { break }
                    try await Task.sleep(for: .seconds(5))
                } while !Task.isCancelled
            } catch {
                if !Task.isCancelled { self.error = error }
            }
        }
    }

    private static func label(_ status: String) -> String {
        switch status {
        case "pending": "Processing"
        case "ready": "Saved"
        case "partial": "Some text was unavailable"
        case "no-text": "No text found"
        case "unavailable": "Extraction unavailable"
        case "blocked": "Lookup blocked"
        default: "Extraction failed"
        }
    }

    private func client() throws -> ShareTransport {
        guard let access = ShareAccess.current else { throw ShareError.unavailable }
        return ShareTransport(access: access)
    }

    private func enrich(_ index: Int, depth: SharePreferences.Depth) async {
        progress = true
        defer { progress = false }
        do {
            try await client().enrich(entry, index: index, depth: depth)
            revision += 1
        } catch { self.error = error }
    }

    private func show(_ item: ShareReceipt.Item, at index: Int) async {
        progress = true
        defer { progress = false }
        do {
            let bytes = try await client().original(entry, index: index)
            let suffix = (item.name as NSString).pathExtension
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(suffix.allSatisfy(\.isLetter) && suffix.count <= 10 ? suffix : "bin")
            try bytes.write(to: file, options: .completeFileProtection)
            original = file
        } catch { self.error = error }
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
