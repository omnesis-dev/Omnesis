// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The mark of one choice among several. Its outline stays visible on the app's dark surfaces, where the
/// system draws an unselected radio button without one.
struct DesktopRadioMark: View {
    let selected: Bool

    var body: some View {
        Image(systemName: selected ? "largecircle.fill.circle" : "circle")
            .font(.system(size: 16)).foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.decorative)
            .accessibilityHidden(true)
    }
}

/// A choice in a `DesktopRadioGroup`.
struct DesktopRadioChoice<Value: Hashable>: Identifiable {
    let value: Value
    let title: String
    var detail: String?
    /// Off for a choice shown only to say why it cannot be made.
    var available = true

    var id: Value {
        value
    }
}

/// Picks one of several choices, as a radio group does: the arrow keys move the choice while the group has
/// the keyboard, and VoiceOver reads the system's own radio buttons.
struct DesktopRadioGroup<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let choices: [DesktopRadioChoice<Value>]
    @Environment(\.isEnabled) private var enabled

    /// The selection as assistive tools change it, which leaves the choices that cannot be made alone.
    private var offered: Binding<Value> {
        Binding { selection } set: { value in
            if choices.contains(where: { $0.value == value && $0.available }) { selection = value }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(choices) { choice in
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
                    DesktopRadioMark(selected: choice.value == selection)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(choice.title).font(DesktopDesignTokens.Typography.body)
                            .foregroundStyle(enabled && choice.available ? DesktopTheme.ink : DesktopTheme.muted)
                        if let detail = choice.detail {
                            Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .contentShape(Rectangle())
                .onTapGesture { offered.wrappedValue = choice.value }
            }
        }
        .focusable(interactions: .activate)
        .onMoveCommand { direction in
            selection = Self.moved(selection, direction, among: choices.filter(\.available).map(\.value))
        }
        .accessibilityRepresentation {
            Picker(title, selection: offered) {
                ForEach(choices) { choice in
                    Text([choice.title, choice.detail].compactMap(\.self).joined(separator: "\n")).tag(choice.value)
                }
            }
            .pickerStyle(.radioGroup)
        }
    }

    /// The choice an arrow key leads to: the next or the previous one, staying at either end.
    static func moved(_ selection: Value, _ direction: MoveCommandDirection, among values: [Value]) -> Value {
        guard let first = values.first else { return selection }
        guard let index = values.firstIndex(of: selection) else { return first }
        switch direction {
        case .up, .left: return values[max(index - 1, 0)]
        case .down, .right: return values[min(index + 1, values.count - 1)]
        @unknown default: return selection
        }
    }
}

/// The system's checkbox with an outline while it is not ticked, which it lacks on the app's dark surfaces.
struct DesktopCheckboxStyle: ToggleStyle {
    @Environment(\.isEnabled) private var enabled

    private var shade: Double {
        enabled ? 1 : 0.5
    }

    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Toggle(configuration).toggleStyle(.checkbox).tint(DesktopTheme.controlFill).labelsHidden()
                .overlay {
                    if !configuration.isOn {
                        RoundedRectangle(cornerRadius: 4).strokeBorder(DesktopTheme.decorative)
                            .frame(width: 16, height: 16).opacity(shade)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
            configuration.label.opacity(shade)
                .contentShape(Rectangle())
                .onTapGesture { configuration.isOn.toggle() }
                .accessibilityHidden(true)
        }
    }
}

extension ToggleStyle where Self == DesktopCheckboxStyle {
    static var desktopCheckbox: DesktopCheckboxStyle {
        DesktopCheckboxStyle()
    }
}

extension View {
    /// One of a few choices side by side, drawn by the system in a fill its white words are readable on.
    func desktopSegments() -> some View {
        pickerStyle(.segmented).tint(DesktopTheme.controlFill)
    }

    /// The system's switch, in a fill its white knob stands out from.
    func desktopSwitch() -> some View {
        toggleStyle(.switch).tint(DesktopTheme.controlFill)
    }
}
