// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import SwiftUI

@MainActor
@Observable
final class ShareDraft {
    enum Phase: Equatable { case loading, editing, saving, sent, queued, unavailable }
    var phase: Phase = .loading
    var parts: [SharePart] = []
    var annotation = ""
    var problem: String?
    var destination = ""
    var skipped = 0
    var ask = Set<UUID>()
    private var changes: [UUID] = []
    private var preferences = SharePreferences()
    var addImage: () -> Void = {}
    var save: () -> Void = {}
    var close: () -> Void = {}

    func install(_ selection: ShareProviderLoader.Selection, preferences: SharePreferences) {
        skipped = selection.skipped
        changes = []
        self.preferences = preferences
        parts = []
        ask = []
        for item in selection.parts {
            add(item)
        }
        phase = .editing
    }

    func add(_ item: SharePart) {
        guard parts.count < ShareCapture.maxItems else { return }
        var part = item
        if item.kind == .url {
            part.depth = item.host.flatMap { preferences.depths?[$0] } ?? preferences.depth
            part.offsetSeconds = item.offsetSeconds ?? SharePreviewDetails.startTime(item.value)
            part.enrich = preferences.policy(for: part) == .always
            if preferences.policy(for: part) == .ask { ask.insert(item.id) }
        }
        parts.append(part)
    }

    /// Only explicit choices persist. Removing a link also removes its pending
    /// preference change. For two links on one host the last decision wins.
    var rememberedChoices: [SharePart] {
        changes.compactMap { id in parts.first { $0.id == id } }
    }

    func choose(_ choice: ShareLinkChoice, id: UUID) {
        guard let index = parts.firstIndex(where: { $0.id == id }),
              parts[index].kind == .url, !parts[index].sensitive else { return }
        ask.remove(id)
        parts[index].enrich = choice != .off
        parts[index].depth = choice == .metadata ? .metadata : .full
        changes.removeAll { $0 == id }
        changes.append(id)
    }

    var canSave: Bool {
        phase == .editing && !parts.isEmpty && annotation.utf16.count <= 8192 &&
            !parts.contains {
                ask.contains($0.id) ||
                    ($0.isAudio && !$0.keepOriginal && !$0.transcribe) ||
                    ($0.kind == .text && $0.selectedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) ||
                    !(0 ... 604_800).contains($0.offsetSeconds ?? 0)
            }
    }
}

enum ShareLinkChoice: String, CaseIterable {
    case full, metadata, off

    var label: String {
        switch self {
        case .full: String(localized: "Full content")
        case .metadata: String(localized: "Metadata")
        case .off: String(localized: "Link only")
        }
    }
}

struct ShareComposer: View {
    @Bindable var draft: ShareDraft
    @State private var confirmSkip = false
    @State private var addLink = false
    @State private var sourceLink = ""

    var body: some View {
        NavigationStack {
            Group {
                switch draft.phase {
                case .editing, .saving: editor
                case .loading: ProgressView("Preparing your share…")
                case .queued:
                    ContentUnavailableView(
                        "Queued on this iPhone",
                        systemImage: "clock.arrow.circlepath",
                        description: Text(String(localized: "Open Omnesis to retry. Check Settings → Share sheet within seven days."))
                    )
                case .sent:
                    ContentUnavailableView(
                        "Saved to your gateway",
                        systemImage: "checkmark.circle",
                        description: Text(String(localized: "Find it in Notes as processing finishes."))
                    )
                case .unavailable:
                    ContentUnavailableView(
                        "Can’t save this share",
                        systemImage: "exclamationmark.triangle",
                        description: Text(draft.problem ?? "Open Omnesis and check that this iPhone is paired with admin access.")
                    )
                }
            }
            .navigationTitle("Save to Omnesis")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if draft.phase == .editing || draft.phase == .loading {
                        Button("Cancel", action: draft.close)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if draft.phase == .saving {
                        ProgressView()
                    } else if draft.phase == .editing {
                        Button("Save") {
                            if draft.skipped > 0 { confirmSkip = true } else { draft.save() }
                        }
                        .disabled(!draft.canSave)
                    } else if draft.phase != .loading {
                        Button("Done", action: draft.close)
                    }
                }
            }
            .confirmationDialog("Save only the items shown?", isPresented: $confirmSkip, titleVisibility: .visible) {
                Button("Save shown items") { draft.save() }
            }
            .alert("Add source link", isPresented: $addLink) {
                TextField("https://", text: $sourceLink)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Add") {
                    draft.add(SharePart(kind: .url, value: sourceLink))
                    sourceLink = ""
                }
                .disabled(SharePart.webLink(sourceLink) == nil)
                Button("Cancel", role: .cancel) { sourceLink = "" }
            }
        }
        .interactiveDismissDisabled(draft.phase == .saving)
    }

    private var editor: some View {
        Form {
            Section {
                HStack(alignment: .top) {
                    TextField("Why save this? (optional)", text: $draft.annotation, axis: .vertical)
                        .accessibilityIdentifier("share.annotation")
                        .lineLimit(3 ... 10)
                    Menu {
                        Button("Add screenshot or photo", systemImage: "photo", action: draft.addImage)
                        Button("Add source link", systemImage: "link") { addLink = true }
                        Button("Add quotation", systemImage: "text.quote") {
                            draft.add(SharePart(kind: .text, value: "", title: "Quotation"))
                        }
                    } label: {
                        Image(systemName: "plus.circle").font(.title3).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Add context")
                    .disabled(draft.parts.count >= ShareCapture.maxItems)
                }
            } header: {
                Label(draft.destination, systemImage: "lock.fill").textCase(nil)
            } footer: {
                if SharePreviewDetails.sensitive(draft.annotation) { secretWarning }
                if draft.annotation.utf16.count > 8192 {
                    Text(String(localized: "Shorten your note to 8,192 characters.")).foregroundStyle(.red)
                }
            }
            if draft.skipped > 0 {
                Label(
                    "Couldn’t read \(draft.skipped) item(s). Only the items shown will be saved.",
                    systemImage: "exclamationmark.triangle"
                )
            }
            if let problem = draft.problem {
                Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
            }
            ForEach($draft.parts) { $part in
                section($part)
            }
        }
        .buttonStyle(.borderless)
        .disabled(draft.phase == .saving)
        .scrollDismissesKeyboard(.interactively)
    }

    private func section(_ binding: Binding<SharePart>) -> some View {
        let part = binding.wrappedValue
        return Section {
            HStack(spacing: 12) {
                icon(part)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: part.kind == .url && part.sensitive ? (part.host ?? "Link") : part.title ?? part.value)
                        .font(.headline).lineLimit(4).textSelection(.enabled)
                    if part.kind == .url, let host = URL(string: part.value)?.host {
                        Text(verbatim: host).font(.subheadline).foregroundStyle(.secondary)
                    } else if part.mimeType != nil {
                        Text(verbatim: fileInfo(part)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                if draft.parts.count > 1 || part.kind != .file { menu(for: part) }
            }
            if part.details.privateContent || (part.kind == .text && SharePreviewDetails.sensitive(part.value)) {
                secretWarning
            }
            if let summary = part.details.summary, !summary.isEmpty {
                Text(verbatim: summary).font(.subheadline).textSelection(.enabled)
            }
            if part.kind == .url {
                enrichment(binding)
            } else if !part.fields.isEmpty {
                ForEach(binding.fields) { $field in
                    Toggle(field.value, isOn: $field.selected)
                }
            } else if part.kind == .text {
                if part.title == "Quotation" {
                    TextField("Paste or type a quotation", text: binding.value, axis: .vertical).lineLimit(2 ... 10)
                } else {
                    DisclosureGroup("Edit quotation") {
                        TextField("Quotation", text: binding.value, axis: .vertical).lineLimit(2 ... 10)
                    }
                }
            } else if part.kind == .file {
                if part.isAudio {
                    Toggle("Transcribe speech", isOn: binding.transcribe)
                }
                if !part.isImage {
                    Toggle("Keep original on gateway", isOn: binding.keepOriginal)
                }
            }
        } footer: {
            footer(part)
        }
    }

    private var secretWarning: some View {
        Label("Check for private keys, passwords or codes before saving.", systemImage: "lock.shield")
            .foregroundStyle(.orange)
    }

    private func fileInfo(_ part: SharePart) -> String {
        let details = part.details
        let suffix = (part.value as NSString).pathExtension.uppercased()
        var info = (1 ... 6).contains(suffix.count) ? [suffix] : []
        if let size = details.size { info.append(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
        if let seconds = details.duration { info.append(SharePreviewDetails.marker(seconds)) }
        return info.joined(separator: " · ")
    }

    @ViewBuilder
    private func icon(_ part: SharePart) -> some View {
        if part.isImage, let source = part.source, let thumbnail = ShareImage.thumbnail(source, maxSize: 144) {
            Image(uiImage: thumbnail)
                .resizable()
                .scaledToFill()
                .frame(width: 48, height: 48)
                .clipShape(RoundedRectangle(cornerRadius: 9))
        } else {
            Image(systemName: part.symbol)
                .font(.title2)
                .foregroundStyle(.tint)
                .frame(width: 44, height: 44)
                .background(.tint.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func menu(for part: SharePart) -> some View {
        Menu {
            if let index = draft.parts.firstIndex(where: { $0.id == part.id }) {
                if index > 0 {
                    Button("Move up", systemImage: "arrow.up") { draft.parts.swapAt(index, index - 1) }
                }
                if index + 1 < draft.parts.count {
                    Button("Move down", systemImage: "arrow.down") { draft.parts.swapAt(index, index + 1) }
                }
                if draft.parts.count > 1 {
                    Button("Remove", systemImage: "trash", role: .destructive) { draft.parts.remove(at: index) }
                }
                if part.kind == .text || part.kind == .url {
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = part.value }
                }
            }
        } label: {
            Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
        }
        .accessibilityLabel("Item options")
    }

    @ViewBuilder
    private func enrichment(_ item: Binding<SharePart>) -> some View {
        let part = item.wrappedValue
        if part.sensitive {
            Label("Sensitive link · enrichment off", systemImage: "lock.shield")
        } else {
            let selection = Binding<ShareLinkChoice?>(
                get: {
                    if draft.ask.contains(part.id) { return nil }
                    if !part.enrich { return .off }
                    return part.depth == .full ? .full : .metadata
                },
                set: { if let choice = $0 { draft.choose(choice, id: part.id) } }
            )
            Picker("Include", selection: selection) {
                if selection.wrappedValue == nil {
                    Text(String(localized: "Choose")).tag(ShareLinkChoice?.none)
                }
                ForEach(ShareLinkChoice.allCases, id: \.self) { choice in
                    Text(choice.label).tag(Optional(choice))
                }
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("share.enrichment")
        }
    }

    @ViewBuilder
    private func footer(_ part: SharePart) -> some View {
        if part.kind == .url {
            let host = part.host ?? ""
            if draft.ask.contains(part.id) {
                Text(String(localized: "Choose what to save from \(host)."))
            } else if !part.enrich {
                Text(String(localized: "Saves the link without visiting \(host)."))
            } else if part.depth == .metadata {
                Text(String(localized: "Fetches the title and description from \(host)."))
            } else {
                Text(String(localized: "Fetches the title, description and available page text or captions from \(host)."))
            }
        } else if part.isAudio {
            Text(String(
                localized: "Choose what to keep. Transcription requires gateway dictation. Trim longer recordings to fit the 32 MB limit."
            ))
        } else if part.isImage {
            Text(String(localized: """
            Saves readable QR codes as text and runs OCR if configured. The gateway then discards the image.
            """))
        } else if part.kind == .file, !part.keepOriginal {
            Text(String(localized: "The gateway discards the original after text extraction, even if the file can’t be read."))
        } else if !part.fields.isEmpty {
            Text(String(localized: "Only checked fields will be shared. The contact photo and notes stay private."))
        } else if part.kind == .text {
            Text(String(localized: "Saved as a quotation, separate from your note."))
        }
    }
}

extension SharePart {
    var symbol: String {
        switch kind {
        case .url: "link"
        case .text: "text.quote"
        case .file: isImage ? "photo" : isAudio ? "waveform" : "doc.text"
        }
    }
}
#endif
