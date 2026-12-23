// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension RecordingSuggestion {
    /// The person it names, as naming someone takes it.
    var who: RecordingWho {
        .person(id: personId ?? "", name: name)
    }
}

/// One voice of a recording: who it is, what it said, and naming it.
@available(iOS 17.0, *)
struct RecordingSpeakerRow: View {
    let speaker: RecordingSpeaker
    let busy: Bool
    let actions: RecordingDetailActions

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            VStack(alignment: .leading, spacing: 3) {
                Text(recordingSpeakerName(speaker))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(speaker.isNamed ? Theme.textPrimary : Theme.textSecondary)
                Text(String(localized: "Speaker \(speaker.speaker) · Spoke for \(recordingLength(speaker.talkMs))"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
                ForEach(Array(speaker.samples.enumerated()), id: \.offset) { _, sample in
                    Text(String(localized: "“\(sample)”"))
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                if !speaker.isSelf {
                    Button("This is me", systemImage: "person.crop.circle.badge.checkmark") {
                        actions.setSpeaker(speaker.speaker, .me)
                    }
                }
                Button("Choose a person or type a name…", systemImage: "person.text.rectangle") {
                    actions.nameSpeaker(speaker.speaker)
                }
                if speaker.isNamed {
                    Button("Clear the name", systemImage: "xmark", role: .destructive) { actions.setSpeaker(speaker.speaker, nil) }
                }
            } label: {
                Text(speaker.isNamed ? "Change" : "Name")
                    .font(.subheadline.weight(.medium))
                    .frame(minWidth: Theme.tapTarget, minHeight: Theme.tapTarget)
            }
            .disabled(busy)
            .accessibilityLabel("Say who speaker \(speaker.speaker) is")
            .accessibilityIdentifier("recording-name-speaker-\(speaker.speaker)")
        }
    }
}

/// Someone on the owner's calendar at the time, to take or to put away.
@available(iOS 17.0, *)
struct RecordingSuggestionRow: View {
    let suggestion: RecordingSuggestion
    let busy: Bool
    let onAccept: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Button(action: onAccept) {
                HStack(spacing: Theme.Spacing.sm) {
                    Image(systemName: "calendar.badge.plus")
                    VStack(alignment: .leading, spacing: 1) {
                        Text(suggestion.name ?? "").font(.subheadline.weight(.medium))
                        if let evidence = suggestion.evidence {
                            Text(String(localized: "On your calendar: \(evidence)"))
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Theme.tapTarget)
                .contentShape(Rectangle())
            }
            .accessibilityHint("Names them")
            Button(action: onDismiss) {
                Image(systemName: "xmark").frame(width: Theme.tapTarget, height: Theme.tapTarget)
            }
            .tint(Theme.textMuted)
            .accessibilityLabel("Dismiss \(suggestion.name ?? "")")
        }
        .buttonStyle(.borderless)
        .disabled(busy)
    }
}

@available(iOS 17.0, *)
struct RecordingChunkRow: View {
    let chunk: RecordingChunk
    let startedAt: Date?
    let player: RecordingPlayer?

    private var offset: String {
        guard let from = startedAt, let at = chunk.startedAt else { return "–" }
        return recordingClock(at.timeIntervalSince(from))
    }

    private var isCurrent: Bool {
        guard let player, player.state != .stopped else { return false }
        return player.currentChunk == chunk.seq
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            Text(offset)
                .font(.footnote.monospacedDigit())
                .foregroundStyle(Theme.textSecondary)
                .frame(minWidth: 52, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(String(localized: "\(recordingLength(chunk.durationMs)) · \(recordingChunkStatusLabel(chunk))"))
                    .font(.footnote)
                    .foregroundStyle(chunk.status == "failed" ? Theme.danger : Theme.textPrimary)
                if chunk.isPlayable, let until = chunk.audioDeletedAt {
                    Text(String(localized: "Audio kept until \(until.formatted(date: .abbreviated, time: .shortened))"))
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if chunk.isPlayable, let player {
                Button { isCurrent ? player.pause() : player.play(chunk: chunk.seq) } label: {
                    Image(systemName: isCurrent ? "pause.circle" : "play.circle")
                        .font(.title3)
                        .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(isCurrent ? "Pause" : "Play from \(offset)")
                .accessibilityIdentifier("recording-play-chunk-\(chunk.seq)")
            }
        }
        .frame(minHeight: Theme.tapTarget)
    }
}

/// Plays the kept audio, with a scrubber over all of it.
@available(iOS 17.0, *)
struct RecordingPlayerBar: View {
    let player: RecordingPlayer
    /// Where the thumb is while the owner drags it; nothing is played until it is let go.
    @State private var scrubbing: Double?

    private var shown: Double {
        scrubbing ?? player.position
    }

    var body: some View {
        VStack(spacing: Theme.Spacing.sm) {
            Slider(
                value: Binding(get: { shown }, set: { scrubbing = $0 }),
                in: 0 ... max(player.timeline.duration, 0.1)
            ) { editing in
                guard !editing, let target = scrubbing else { return }
                scrubbing = nil
                player.seek(to: target)
            }
            .accessibilityLabel("Position in the recording")
            .accessibilityValue(recordingClock(player.timeline.recordingOffset(at: shown)))
            HStack {
                Text(recordingClock(shown))
                Spacer()
                Text(recordingClock(player.timeline.duration))
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(Theme.textSecondary)
            HStack(spacing: 36) {
                control("gobackward.15", label: "Back 15 seconds") { player.skip(-15) }
                Button { player.toggle() } label: {
                    ZStack {
                        Image(systemName: player.state == .playing ? "pause.circle.fill" : "play.circle.fill")
                            .font(.system(size: 44))
                            .opacity(player.state == .loading ? 0 : 1)
                        if player.state == .loading { ProgressView() }
                    }
                    .frame(width: 52, height: 52)
                }
                .accessibilityLabel(player.state == .stopped ? "Play" : "Pause")
                .accessibilityIdentifier("recording-play")
                control("goforward.15", label: "Forward 15 seconds") { player.skip(15) }
            }
            .buttonStyle(.borderless)
            if let failure = player.failure {
                Text(failure).font(.caption).foregroundStyle(Theme.danger)
            }
        }
        .padding(.vertical, Theme.Spacing.sm)
        .task(id: player.state) {
            while player.state == .playing, !Task.isCancelled {
                player.tick()
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    private func control(_ symbol: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.title2).frame(width: Theme.tapTarget, height: Theme.tapTarget)
        }
        .accessibilityLabel(label)
    }
}
#endif
