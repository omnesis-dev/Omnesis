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
    var recent: [ShareOutbox.Entry] = []
    var appendTo: String?
    var remember: [String: SharePreferences.Policy] = [:]
    var ask = Set<UUID>()
    var acknowledged = false
    private var preferences = SharePreferences()
    var addImage: () -> Void = {}
    var save: () -> Void = {}
    var close: () -> Void = {}

    func install(_ selection: ShareProviderLoader.Selection, preferences: SharePreferences) {
        skipped = selection.skipped
        acknowledged = preferences.acknowledged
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
            part.depth = preferences.depth
            part.offsetSeconds = item.offsetSeconds ?? SharePreviewDetails.startTime(item.value)
            part.enrich = preferences.policy(for: part) == .always
            if preferences.policy(for: part) == .ask { ask.insert(item.id) }
        }
        parts.append(part)
    }

    var targetFull: Bool {
        guard let appendTo, let target = recent.first(where: { $0.id == appendTo }) else { return false }
        return target.count + parts.count > ShareCapture.maxItems
    }

    var canSave: Bool {
        phase == .editing && !targetFull && !parts.isEmpty && annotation.utf16.count <= 8192 &&
            !parts.contains {
                ask.contains($0.id) ||
                    ($0.isAudio && !$0.keepOriginal && !$0.transcribe) ||
                    ($0.kind == .text && $0.selectedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) ||
                    !(0 ... 604_800).contains($0.offsetSeconds ?? 0)
            }
    }
}

struct ShareComposer: View {
    @Bindable var draft: ShareDraft
    @State private var editingImage: SharePart?
    @State private var confirmSkip = false
    @State private var explain = false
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
                            if draft.skipped > 0 { confirmSkip = true } else { proceed() }
                        }
                        .disabled(!draft.canSave)
                    } else if draft.phase != .loading {
                        Button("Done", action: draft.close)
                    }
                }
            }
            .confirmationDialog("Save only the items shown?", isPresented: $confirmSkip, titleVisibility: .visible) {
                Button("Save shown items") { proceed() }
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
            .alert("Enrich shared links?", isPresented: $explain) {
                Button("Save and enrich") {
                    draft.acknowledged = true
                    draft.save()
                }
                Button("Save without enrichment") {
                    for index in draft.parts.indices {
                        draft.parts[index].enrich = false
                    }
                    draft.save()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(String(
                    localized: "Sites see the link and your gateway’s IP address. Change the default in Omnesis → Settings → Share sheet."
                ))
            }
            .sheet(item: $editingImage) { part in
                ShareImageEditor(part: part) { updated in
                    if let index = draft.parts.firstIndex(where: { $0.id == part.id }) {
                        draft.parts[index] = updated
                    }
                }
            }
        }
        .interactiveDismissDisabled(draft.phase == .saving)
    }

    private func proceed() {
        if !draft.acknowledged, draft.parts.contains(where: \.enrich) { explain = true } else { draft.save() }
    }

    private var editor: some View {
        Form {
            Section {
                if !draft.recent.isEmpty {
                    Picker("Save to", selection: $draft.appendTo) {
                        Text(String(localized: "New note")).tag(String?.none)
                        ForEach(draft.recent) { entry in
                            Text(entry.created.formatted(date: .abbreviated, time: .shortened)).tag(Optional(entry.id))
                        }
                    }
                }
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
                        Image(systemName: "plus.circle").font(.title3).frame(width: 38, height: 38)
                    }
                    .accessibilityLabel("Add context")
                    .disabled(draft.parts.count >= ShareCapture.maxItems)
                }
            } header: {
                Label(draft.destination, systemImage: "lock.fill").textCase(nil)
            } footer: {
                if draft.targetFull {
                    Text(String(
                        localized: "This note would exceed 16 items. Choose New note or remove an item."
                    )).foregroundStyle(.red)
                }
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
                    } else if let mime = part.mimeType {
                        Text(verbatim: fileInfo(mime, part.details)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                menu(for: part)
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
                if part.isImage {
                    Button("Rotate or redact") { editingImage = part }
                    Button("Read QR code as text") { Task { await readCode(part) } }
                        .disabled(draft.parts.count >= ShareCapture.maxItems)
                }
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

    private func fileInfo(_ mime: String, _ details: SharePreviewDetails) -> String {
        var info = [mime]
        if let size = details.size { info.append(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
        if let seconds = details.duration { info.append(SharePreviewDetails.marker(seconds)) }
        return info.joined(separator: " · ")
    }

    @ViewBuilder
    private func icon(_ part: SharePart) -> some View {
        if part.isImage, let source = part.source, let thumbnail = ShareImageEditor.thumbnail(source, maxSize: 144) {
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

    private func readCode(_ part: SharePart) async {
        guard let url = part.source else { return }
        let code = await Task.detached { ShareImageEditor.code(url) }.value
        guard draft.phase == .editing, draft.parts.contains(part), draft.parts.count < ShareCapture.maxItems else { return }
        if let code {
            draft.parts.append(SharePart(kind: .text, value: code, title: "QR text"))
            draft.problem = nil
        } else {
            draft.problem = "No readable QR code found."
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
            Image(systemName: "ellipsis.circle").frame(width: 36, height: 44)
        }
        .accessibilityLabel("Item options")
    }

    @ViewBuilder
    private func enrichment(_ item: Binding<SharePart>) -> some View {
        let part = item.wrappedValue
        if part.sensitive {
            Label("Sensitive link · enrichment off", systemImage: "lock.shield")
        } else if draft.ask.contains(part.id) {
            Text(String(localized: "Enrich this link?")).font(.headline)
            HStack {
                Button("Link only") {
                    item.enrich.wrappedValue = false
                    draft.ask.remove(part.id)
                }
                Button("Enrich") {
                    item.enrich.wrappedValue = true
                    draft.ask.remove(part.id)
                }
            }
            .buttonStyle(.bordered)
        } else {
            Toggle("Enrich this link", isOn: item.enrich)
        }
        if let marker = part.offsetSeconds, (0 ... 604_800).contains(marker) {
            Label(SharePreviewDetails.marker(marker), systemImage: "timer")
        }
        DisclosureGroup("Link details") {
            Text(verbatim: part.value).textSelection(.enabled).font(.footnote)
            TextField("Start time in seconds", value: item.offsetSeconds, format: .number.grouping(.never)).keyboardType(.numberPad)
            if !(0 ... 604_800).contains(part.offsetSeconds ?? 0) {
                Text(String(localized: "Choose a time between 0 and 604,800 seconds.")).foregroundStyle(.red)
            }
            if let host = part.host, !part.sensitive {
                Picker("Future shares from this site", selection: $draft.remember[host]) {
                    Text(String(localized: "No change")).tag(SharePreferences.Policy?.none)
                    Text(String(localized: "Always enrich")).tag(Optional(SharePreferences.Policy.always))
                    Text(String(localized: "Ask each time")).tag(Optional(SharePreferences.Policy.ask))
                    Text(String(localized: "Never enrich")).tag(Optional(SharePreferences.Policy.never))
                }
            }
        }
        if part.enrich {
            Picker("Include", selection: item.depth) {
                Text(String(localized: "Metadata")).tag(SharePreferences.Depth.metadata)
                Text(String(localized: "Full text")).tag(SharePreferences.Depth.full)
            }
            .pickerStyle(.segmented)
        }
    }

    @ViewBuilder
    private func footer(_ part: SharePart) -> some View {
        if part.kind == .url {
            if part.enrich || draft.ask.contains(part.id) {
                Text(String(
                    localized: "The site receives the link and your gateway’s IP address. Full text includes available captions."
                ))
            } else {
                Text(String(localized: "Your gateway won’t visit this link."))
            }
        } else if part.isAudio {
            Text(String(
                localized: "Choose what to keep. Transcription requires gateway dictation. Trim longer recordings to fit the 32 MB limit."
            ))
        } else if part.isImage {
            Text(String(localized: """
            Your gateway discards the image after processing and keeps text if OCR is configured. \
            Your iPhone resizes the image and removes location data before sending.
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
