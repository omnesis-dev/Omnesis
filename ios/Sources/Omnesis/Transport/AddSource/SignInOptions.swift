// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One way a sign-in can come back, as the gateway lists them in the order
/// they are tried. An entry this app cannot read is left out of the list.
struct ReturnWay: Decodable, Equatable {
    enum Via: String, Decodable {
        case loopback, gateway, page
    }

    var via: Via
    /// The address the browser ends on.
    var address: String
    /// What to start over without, to have the sign-in come back this way.
    /// Only the gateway knows what the entries mean.
    var skip: [String]
    /// The way the sign-in on the screen uses.
    var isCurrent = false
    /// Turned down before another way brought an earlier sign-in back.
    var isPassedOver = false
}

extension ReturnWay {
    private enum CodingKeys: String, CodingKey {
        case via, address, skip
        case isCurrent = "current"
        case isPassedOver = "passedOver"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        via = try values.decode(Via.self, forKey: .via)
        address = try values.decode(String.self, forKey: .address)
        skip = try values.decode([String].self, forKey: .skip)
        isCurrent = values.readable(Bool.self, .isCurrent) ?? false
        isPassedOver = values.readable(Bool.self, .isPassedOver) ?? false
    }
}

/// One row of the list that helps a sign-in come back.
struct SignInOption: Equatable, Identifiable {
    enum Action: Equatable {
        /// The way in use: nothing to do but sign in.
        case stay
        /// The link is opened on the collector's own computer, where the last page loads.
        case useComputer
        case startOver(without: [String])
        case paste
    }

    var title: String
    var detail: String?
    var isPassedOver = false
    var action: Action

    var id: String {
        "\(title) \(detail ?? "")"
    }
}

extension SignInStep.Page {
    /// Whether this phone leaves the last page to the collector's computer,
    /// since it cannot catch the address the sign-in returns to.
    func waitsOnComputer(comesBack: Bool) -> Bool {
        finishesOnCollector && (route == nil || !comesBack)
    }

    /// The ways to have this sign-in come back. `phone` and `machine` name this
    /// device and the collector's computer.
    func options(waitsOnComputer: Bool, phone: String, machine: String) -> [SignInOption] {
        var options = ways.map { way in
            let title = switch way.via {
            case .gateway: AddSourceCopy.wayGateway
            case .page: AddSourceCopy.wayPage
            case .loopback: waitsOnComputer ? machine : phone
            }
            let action: SignInOption.Action = if waitsOnComputer, way.via == .loopback {
                .useComputer
            } else {
                way.isCurrent ? .stay : .startOver(without: way.skip)
            }
            return SignInOption(title: title, detail: way.address, isPassedOver: way.isPassedOver, action: action)
        }
        if waitsOnComputer, !options.contains(where: { $0.action == .useComputer }) {
            options.insert(SignInOption(title: machine, action: .useComputer), at: 0)
        }
        if ways.isEmpty, let otherWay {
            options.append(SignInOption(title: AddSourceCopy.wayOther, action: .startOver(without: otherWay)))
        }
        if acceptsPaste {
            options.append(SignInOption(title: AddSourceCopy.wayPaste, detail: AddSourceCopy.wayPasteDetail, action: .paste))
        }
        return options
    }
}
