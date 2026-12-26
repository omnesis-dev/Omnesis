// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The part of a source its Resync sheet can act on alone: one of `devices`,
/// in one of `modes`. Empty modes leave only the whole source.
struct ResyncMembers {
    var devices: [DeviceChoice] = []
    var modes: [SourceResyncMode] = []

    var offered: Bool {
        !devices.isEmpty && !modes.isEmpty
    }
}

/// The Resync sheet of a source: what to resync where one device can be read
/// again on its own, and how — in place or from scratch — with what the picked
/// way does in plain words. In place is selected on opening, so confirming without
/// choosing anything deletes nothing; the confirm button turns red only while
/// from scratch is selected. Android draws the same sheet and the portal the
/// same dialog, in the same words.
@available(iOS 17.0, *)
struct SourceResyncSheet: View {
    @Environment(\.dismiss) private var dismiss

    let sourceName: String
    let modes: [SourceResyncMode]
    let brainNote: Bool
    let contents: [ResyncContentOffer]
    let members: ResyncMembers
    let onConfirm: (SourceResyncRequest) -> Void

    @State private var pickedContent: ResyncContent?
    @State private var picked: SourceResyncMode
    @State private var deviceId: String?

    /// `initialMode`, `initialDeviceId` and `initialContent` open the sheet on
    /// something other than all of the source in its default mode; previews
    /// and snapshots use them to show each selection.
    init(
        sourceName: String,
        modes: [SourceResyncMode],
        brainNote: Bool,
        contents: [ResyncContentOffer] = [],
        members: ResyncMembers = ResyncMembers(),
        initialMode: SourceResyncMode? = nil,
        initialDeviceId: String? = nil,
        initialContent: ResyncContent? = nil,
        onConfirm: @escaping (SourceResyncRequest) -> Void
    ) {
        self.sourceName = sourceName
        self.modes = modes
        self.brainNote = brainNote
        self.contents = contents
        self.members = members
        self.onConfirm = onConfirm
        let opening = initialMode ?? SourceResyncOffer.choice(modes).defaultMode ?? .inPlace
        _picked = State(initialValue: opening)
        _deviceId = State(initialValue: initialDeviceId)
        _pickedContent = State(initialValue: initialContent)
    }

    private var device: DeviceChoice? {
        members.offered ? members.devices.first { $0.id == deviceId } : nil
    }

    private var offeredModes: [SourceResyncMode] {
        device == nil ? modes : members.modes
    }

    /// The kinds of content that can be fetched on their own, which only
    /// happens in place.
    private var offeredContents: [ResyncContentOffer] {
        offeredModes.contains(.inPlace) ? contents : []
    }

    private var content: ResyncContentOffer? {
        offeredContents.first { $0.content == pickedContent }
    }

    /// The picked mode, or the first one offered when the picked device does
    /// not have it.
    private var mode: SourceResyncMode {
        content != nil ? .inPlace : offeredModes.contains(picked) ? picked : offeredModes.first ?? .inPlace
    }

    var body: some View {
        GroupedQuestionSheet(
            title: SourceResyncCopy.title(sourceName: sourceName),
            cancelTitle: SourceAdminCopy.cancel,
            confirm: GroupedQuestionConfirm(title: SourceResyncCopy.confirm(mode), destructive: mode == .fromScratch) {
                onConfirm(SourceResyncRequest(mode: mode, deviceId: device?.id, content: content?.content))
                dismiss()
            },
            detents: members.offered || !offeredContents.isEmpty ? [.large] : [.medium, .large]
        ) {
            if members.offered {
                Section {
                    GroupedChoiceRow(
                        title: SourceAdminCopy.wholeSource, caption: SourceAdminCopy.everyDevice, selected: device == nil
                    ) { deviceId = nil }
                    ForEach(members.devices) { candidate in
                        GroupedChoiceRow(
                            title: candidate.name,
                            caption: candidate.offline ? SourceAdminCopy.deviceOffline : nil,
                            selected: candidate.id == device?.id
                        ) { deviceId = candidate.id }
                    }
                } header: {
                    Text(SourceAdminCopy.resyncWhat)
                }
                .textCase(nil)
                .groupedRows()
            }
            if !offeredContents.isEmpty { contentSection }
            if content == nil { modeSection }
        }
    }

    private var contentSection: some View {
        Section {
            GroupedChoiceRow(title: PictureCopy.everything, selected: content == nil) { pickedContent = nil }
            ForEach(offeredContents, id: \.content) { offer in
                GroupedChoiceRow(title: PictureCopy.only(offer.content), selected: offer == content) {
                    pickedContent = offer.content
                }
            }
        } header: {
            Text(PictureCopy.readAgain)
        } footer: {
            if let content { Text(PictureCopy.onlyDetail(content, source: sourceName)) }
        }
        .textCase(nil)
        .groupedRows()
    }

    private var modeSection: some View {
        Section {
            ForEach(offeredModes, id: \.self) { candidate in
                let option = option(candidate)
                GroupedChoiceRow(title: option.title, caption: candidate.summary, selected: candidate == mode) {
                    picked = candidate
                }
            }
        } header: {
            Text(SourceAdminCopy.resyncHow)
        } footer: {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(option(mode).body)
                if let note = option(mode).note { Text(note).foregroundStyle(Theme.warning) }
                if mode == .inPlace, let footnote { Text(footnote) }
            }
        }
        .textCase(nil)
        .groupedRows()
    }

    private func option(_ mode: SourceResyncMode) -> SourceResyncOption {
        SourceResyncCopy.option(mode, sourceName: sourceName, brainNote: brainNote, device: device?.name)
    }

    private var footnote: String? {
        if device != nil, offeredModes == [.inPlace] { return SourceAdminCopy.memberFootnote }
        return SourceResyncCopy.footnote(modes: offeredModes)
    }
}

extension SourceResyncMode {
    /// What the mode does, in a few words under its name.
    var summary: String {
        switch self {
        case .inPlace: SourceAdminCopy.resyncInPlaceSummary
        case .fromScratch: SourceAdminCopy.resyncFromScratchSummary
        }
    }
}

@available(iOS 17.0, *)
extension View {
    /// Presents what a source's Resync action asks before it runs: the
    /// two-mode sheet on a gateway that resyncs in modes, or a plain
    /// confirmation of the delete on one that only resyncs from scratch.
    func sourceResyncConfirmation(
        isPresented: Binding<Bool>,
        prompt: SourceResyncPrompt,
        onConfirm: @escaping (SourceResyncRequest) -> Void
    )
        -> some View {
        modifier(SourceResyncConfirmation(
            isPresented: isPresented,
            prompt: prompt,
            onConfirm: onConfirm
        ))
    }
}

/// What a source's Resync has to offer and to say.
struct SourceResyncPrompt {
    let offer: SourceResyncOffer
    let sourceName: String
    let brainNote: Bool
    var contents: [ResyncContentOffer] = []
    let members: ResyncMembers
}

@available(iOS 17.0, *)
private struct SourceResyncConfirmation: ViewModifier {
    @Binding var isPresented: Bool
    let prompt: SourceResyncPrompt
    let onConfirm: (SourceResyncRequest) -> Void

    private var modes: [SourceResyncMode]? {
        if case .choice(let modes) = prompt.offer { modes } else { nil }
    }

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: Binding(get: { isPresented && modes != nil }, set: { isPresented = $0 })) {
                SourceResyncSheet(
                    sourceName: prompt.sourceName,
                    modes: modes ?? [],
                    brainNote: prompt.brainNote,
                    contents: prompt.contents,
                    members: prompt.members,
                    onConfirm: onConfirm
                )
            }
            .alert(
                SourceResyncCopy.wipeOnlyTitle,
                isPresented: Binding(get: { isPresented && prompt.offer == .wipeOnly }, set: { isPresented = $0 })
            ) {
                Button("Resync", role: .destructive) { onConfirm(SourceResyncRequest(mode: .fromScratch)) }
                Button(SourceAdminCopy.cancel, role: .cancel) {}
            } message: {
                Text(SourceResyncCopy.wipeOnlyMessage)
            }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Resync — in place selected") {
    SourceResyncSheet(sourceName: "Gmail", modes: SourceResyncMode.allCases, brainNote: false, onConfirm: { _ in })
}

@available(iOS 17.0, *)
#Preview("Resync — from scratch selected") {
    SourceResyncSheet(
        sourceName: "Gmail",
        modes: SourceResyncMode.allCases,
        brainNote: false,
        initialMode: .fromScratch,
        onConfirm: { _ in }
    )
}

@available(iOS 17.0, *)
#Preview("Resync — from scratch, Brain on") {
    SourceResyncSheet(
        sourceName: "Gmail",
        modes: SourceResyncMode.allCases,
        brainNote: true,
        initialMode: .fromScratch,
        onConfirm: { _ in }
    )
}

@available(iOS 17.0, *)
#Preview("Resync — one device") {
    SourceResyncSheet(
        sourceName: "Notes",
        modes: SourceResyncMode.allCases,
        brainNote: false,
        members: ResyncMembers(
            devices: SourceAdminPreviewData.partitionedOptions.members,
            modes: SourceAdminPreviewData.partitionedOptions.memberModes
        ),
        initialMode: .fromScratch,
        initialDeviceId: "dev_travel",
        onConfirm: { _ in }
    )
}

@available(iOS 17.0, *)
#Preview("Resync — only pictures") {
    SourceResyncSheet(
        sourceName: "Gmail",
        modes: SourceResyncMode.allCases,
        brainNote: false,
        contents: [ResyncContentOffer(content: .pictures, narrow: true), ResyncContentOffer(content: .pdfs, narrow: false)],
        initialContent: .pictures,
        onConfirm: { _ in }
    )
}

@available(iOS 17.0, *)
#Preview("Resync — presented over a source") {
    Color.clear.sheet(isPresented: .constant(true)) {
        SourceResyncSheet(sourceName: "Gmail", modes: SourceResyncMode.allCases, brainNote: true, onConfirm: { _ in })
    }
}
#endif
#endif
