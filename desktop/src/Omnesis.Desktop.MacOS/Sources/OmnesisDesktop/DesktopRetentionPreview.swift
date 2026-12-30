// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// A local draft. Only the separate confirmation in StorageView can change the library.
struct DesktopRetentionPreview: View {
    typealias Point = DesktopStorageSnapshot.RetentionPreview.Point
    let preview: DesktopStorageSnapshot.RetentionPreview?
    let current: String
    let days: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text("Current limit · \(current)").foregroundStyle(DesktopTheme.secondary)
            if let preview {
                if let cutoff = preview.cutoff, let days {
                    Text("Keep the last \(days) days. Today that would remove history before \(cutoff.formatted(date: .abbreviated, time: .shortened)).")
                } else {
                    Text("Keep everything still in the library. Removed history won’t return.")
                }
                if let first = preview.points.first, let last = preview.points.last {
                    history(preview.points, first: first.month, last: last.month, cutoff: preview.cutoff)
                }
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    metric("Keep", preview.kept, .kept)
                    metric("Estimated removal", preview.removable, .removable)
                    if preview.uncertain > 0 { metric("Uncertain", preview.uncertain, .uncertain) }
                }
                if preview.uncertain > 0 {
                    Text("The cutoff month and items without a reliable date are excluded from the estimate.")
                }
                if preview.partialIndex { Text("Some search index sizes are unavailable.") }
                if days != nil { Text("Protected items stay. Omnesis may reuse space before disk usage drops.") }
            } else {
                Text("Monthly sizes are unavailable. Omnesis can’t estimate how much space this change would save.")
            }
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .foregroundStyle(DesktopTheme.secondary)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("storage-retention-preview")
    }

    /// Nothing to remove is an amount like the others: "0 KB", not the "Zero KB" of a sentence.
    private static let sizes: ByteCountFormatter = {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        formatter.allowedUnits = [.useKB, .useMB, .useGB, .useTB]
        formatter.allowsNonnumericFormatting = false
        return formatter
    }()

    private func metric(_ title: String, _ bytes: Int64, _ outcome: Point.Outcome) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
            Text(Self.sizes.string(fromByteCount: bytes))
                .font(DesktopDesignTokens.Typography.body.weight(.semibold)).monospacedDigit()
                .foregroundStyle(color(outcome))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func color(_ outcome: Point.Outcome) -> Color {
        switch outcome {
        case .kept: DesktopTheme.accent
        case .removable: DesktopTheme.danger
        case .uncertain: DesktopTheme.warning
        }
    }

    /// Preserve calendar gaps without creating a view for every elapsed month.
    private func history(_ points: [Point], first: String, last: String, cutoff: Date?) -> some View {
        let total = max(1, points.reduce(CGFloat.zero) { $0 + CGFloat($1.bytes) })
        let start = ordinal(first)
        let span = CGFloat(ordinal(last) - start + 1)
        let boundary = cutoff.flatMap { date -> CGFloat? in
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
            guard let month = calendar.dateInterval(of: .month, for: date) else { return nil }
            let position = ordinal(String(DesktopStorageSnapshot.cutoff(date).prefix(7))) - start
            return CGFloat(position) + CGFloat(date.timeIntervalSince(month.start) / month.duration)
        }
        return VStack(spacing: 4) {
            Canvas { context, size in
                let step = size.width / span
                let width = max(1, step * 0.85)
                var line = Path()
                var y = size.height
                line.move(to: CGPoint(x: 0, y: y))
                for point in points where point.bytes > 0 {
                    let left = CGFloat(ordinal(point.month) - start) * step
                    let height = size.height * CGFloat(point.bytes) / total
                    let rect = CGRect(x: left + (step - width) / 2, y: size.height - max(1, height), width: width, height: max(1, height))
                    context.fill(Path(rect), with: .color(color(point.outcome).opacity(0.75)))
                    line.addLine(to: CGPoint(x: left, y: y))
                    y -= height
                    line.addLine(to: CGPoint(x: left + step, y: y))
                }
                context.stroke(line, with: .color(DesktopTheme.ink), lineWidth: 2)
                if let boundary, boundary >= 0, boundary <= span {
                    var marker = Path()
                    marker.move(to: CGPoint(x: boundary * step, y: 0))
                    marker.addLine(to: CGPoint(x: boundary * step, y: size.height))
                    context.stroke(marker, with: .color(DesktopTheme.danger), style: StrokeStyle(lineWidth: 2, dash: [4, 4]))
                }
            }
            .frame(height: 110)
            .overlay(alignment: .bottom) { DesktopTheme.border.frame(height: 1) }
            HStack {
                Text(first)
                Spacer()
                Text("Storage by month · Line shows cumulative size")
                Spacer()
                if first != last { Text(last) }
            }.font(DesktopDesignTokens.Typography.metadata)
        }
        .accessibilityElement(children: .combine)
    }

    private func ordinal(_ month: String) -> Int {
        (Int(month.prefix(4)) ?? 0) * 12 + (Int(month.suffix(2)) ?? 0)
    }
}
