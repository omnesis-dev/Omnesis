// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Preparing the library, one stage at a time: what is done, what runs now and why it takes a
/// moment, and what is left. The runtime moves it on by itself.
struct DesktopSetupProgressView: View {
    let progress: DesktopSetupProgress

    var body: some View {
        DesktopRowGroup {
            ForEach(Array(progress.steps.enumerated()), id: \.element.id) { index, step in
                if index > 0 { DesktopRowSeparator() }
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                    mark(step.state).frame(width: 20, height: 20)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(step.title)
                            .font(step.state == .current ? DesktopDesignTokens.Typography.body.weight(.semibold) :
                                DesktopDesignTokens.Typography.body)
                            .foregroundStyle(step.state == .upcoming ? DesktopTheme.secondary : DesktopTheme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        if let detail = step.detail {
                            Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("setup-step-detail")
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(step.title)
                .accessibilityValue([Self.spoken(step.state), step.detail].compactMap { $0 }.joined(separator: " · "))
                .accessibilityIdentifier("setup-step-" + step.id)
            }
        }
        .accessibilityIdentifier("setup-progress")
    }

    @ViewBuilder private func mark(_ state: DesktopSetupProgress.StepState) -> some View {
        switch state {
        case .done: Image(systemName: "checkmark.circle.fill").font(.system(size: 16)).foregroundStyle(DesktopTheme.success)
        case .current: ProgressView().controlSize(.small)
        case .upcoming: Image(systemName: "circle").font(.system(size: 16)).foregroundStyle(DesktopTheme.decorative)
        }
    }

    static func spoken(_ state: DesktopSetupProgress.StepState) -> String {
        switch state {
        case .done: "Done"
        case .current: "In progress"
        case .upcoming: "Not started"
        }
    }
}
