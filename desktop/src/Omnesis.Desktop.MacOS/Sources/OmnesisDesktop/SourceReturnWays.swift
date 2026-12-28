// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// One way a sign-in can come back, as the library lists them in the order they are tried.
struct SourceReturnWay: Decodable, Equatable {
    enum Via: String, Decodable { case loopback, gateway, page }

    let via: Via
    /// The address the browser ends on.
    let address: String
    /// What to start over without, to have the sign-in come back this way. Only the library reads it.
    let skip: [String]
    /// The way the open sign-in uses.
    let isCurrent: Bool
    /// Turned down before another way brought an earlier sign-in back.
    let isPassedOver: Bool

    private enum CodingKeys: String, CodingKey { case via, address, skip, current, passedOver }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        via = try values.decode(Via.self, forKey: .via)
        address = try values.decode(String.self, forKey: .address)
        skip = try values.decode([String].self, forKey: .skip)
        isCurrent = (try? values.decode(Bool.self, forKey: .current)) ?? false
        isPassedOver = (try? values.decode(Bool.self, forKey: .passedOver)) ?? false
    }
}

/// The ways in a challenge that this version can offer. Reading them never fails: an entry it cannot
/// read is left out, and anything but a list holds none.
struct SourceReturnWays: Decodable {
    let list: [SourceReturnWay]

    private struct Entry: Decodable {
        let way: SourceReturnWay?
        init(from decoder: Decoder) {
            way = try? SourceReturnWay(from: decoder)
        }
    }

    init(from decoder: Decoder) {
        list = ((try? [Entry](from: decoder)) ?? []).compactMap(\.way)
    }
}

/// One row of the list that helps a sign-in come back.
struct SourceReturnOption: Equatable, Identifiable {
    enum Action: Equatable {
        /// The way in use: nothing to do but sign in.
        case stay
        case startOver(without: [String])
        case paste
    }

    /// Also the row's accessibility identifier.
    let id: String
    let title: String
    var detail: String?
    var mark: String?
    let action: Action

    /// `localhost` names the computer whose browser can come back to that address. `otherWay` counts only
    /// for a library that does not list its ways.
    static func list(ways: [SourceReturnWay], otherWay: [String]?, localhost: String, acceptsPaste: Bool) -> [Self] {
        var options = ways.enumerated().map { index, way in
            let title = switch way.via {
            case .gateway: "Your gateway"
            case .page: "Omnesis sign-in page"
            case .loopback: localhost
            }
            return Self(
                id: "source-auth-way-\(index + 1)",
                title: title,
                detail: way.address,
                mark: way.isCurrent ? "Using this one" : way.isPassedOver ? "Skipped last time" : nil,
                action: way.isCurrent ? .stay : .startOver(without: way.skip)
            )
        }
        if ways.isEmpty, let otherWay, !otherWay.isEmpty {
            options.append(Self(id: "source-auth-other-way", title: "Try another way", action: .startOver(without: otherWay)))
        }
        if acceptsPaste {
            options.append(Self(
                id: "source-auth-paste",
                title: "Paste it yourself",
                detail: "Finish in any browser, then paste the last page’s address.",
                action: .paste
            ))
        }
        return options
    }
}

/// The ways for a sign-in to come back, one a row. The row for pasting unfolds `form` in place.
struct SourceReturnList<PasteForm: View>: View {
    let options: [SourceReturnOption]
    @Binding var pasting: Bool
    let startOver: ([String]) -> Void
    @ViewBuilder var form: () -> PasteForm

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text("Choose another way for the sign-in to come back.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            DesktopRowGroup {
                ForEach(options) { option in
                    if option.id != options.first?.id { DesktopRowSeparator() }
                    row(option)
                    if option.action == .paste, pasting {
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) { form() }
                            .padding(DesktopDesignTokens.Space.medium)
                    }
                }
            }
        }
    }

    @ViewBuilder private func row(_ option: SourceReturnOption) -> some View {
        switch option.action {
        case .stay:
            SourceReturnRow(option: option, symbol: nil, marked: !pasting)
                .accessibilityElement(children: .combine).accessibilityIdentifier(option.id)
        case .startOver(let ways):
            Button { startOver(ways) } label: { SourceReturnRow(option: option, symbol: "chevron.right") }
                .buttonStyle(.plain).accessibilityIdentifier(option.id)
        case .paste:
            Button { pasting.toggle() } label: {
                SourceReturnRow(option: option, symbol: pasting ? "chevron.up" : "chevron.down")
            }
            .buttonStyle(.plain).accessibilityIdentifier(option.id)
        }
    }
}

private struct SourceReturnRow: View {
    let option: SourceReturnOption
    /// Shown at the end of a row that does something.
    let symbol: String?
    var marked = true
    @State private var hovered = false

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            VStack(alignment: .leading, spacing: 2) {
                Text(option.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                if let detail = option.detail {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .lineLimit(1).truncationMode(.middle).help(detail)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if marked, let mark = option.mark {
                Text(mark).font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(option.action == .stay ? DesktopTheme.accent : DesktopTheme.secondary)
            }
            if let symbol {
                Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .background(
            hovered && symbol != nil ? DesktopTheme.hover : Color.clear,
            in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
        )
        .contentShape(Rectangle())
        .onHover { hovered = $0 }
    }
}
