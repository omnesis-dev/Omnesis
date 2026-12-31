// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the Models and Backends rows say, worked out from the overview.
extension ModelManagement {
    struct CapabilityStatus: Equatable {
        let state: CapabilityState
        /// "Provider · Model", when one is in use.
        let model: String?
        let confidential: Bool
        /// Why it needs attention, as the gateway says it.
        let reason: String?
        /// Just chosen, and still loading.
        var starting = false

        var word: String {
            if starting { return String(localized: "Starting") }
            return switch state {
            case .on: String(localized: "On")
            case .warn: String(localized: "Needs attention")
            case .off: String(localized: "Not configured")
            }
        }
    }

    /// A model that keeps failing, or a default that cannot do this, needs attention even while it is assigned.
    static func capabilityStatus(_ cap: CapabilityMeta, overview: ModelsOverview, starting: Bool = false) -> CapabilityStatus {
        let assignment = overview.inference.assignments[cap.role]
        let failing = overview.inference.health?.warnings.contains { $0.role == cap.role } == true
        let broken = failing || cap.unresolvedModelReason(in: overview) != nil
        let state = broken ? CapabilityState.warn : state(assignment)
        let starts = starting && !broken && state == .warn
        let display = state == .off ? nil : overview.assignmentDisplays[cap.role].flatMap { $0.configured ? $0 : nil }
        let model = display.map { [$0.providerLabel, $0.modelName].filter { !$0.isEmpty }.joined(separator: " · ") }
        return CapabilityStatus(
            state: state,
            model: model?.isEmpty == false ? model : nil,
            confidential: display?.confidential == true,
            reason: state == .warn && !starts && assignment?.reason?.isEmpty == false ? assignment?.reason : nil,
            starting: starts
        )
    }

    /// What the model in use says about itself on its page.
    static func availabilityWord(unavailable: Bool, starting: Bool) -> String {
        guard unavailable else { return String(localized: "Available") }
        return starting ? String(localized: "Starting") : String(localized: "Unavailable")
    }

    /// The assignment the gateway records once `option` is applied.
    static func assignment(of option: PickerOption) -> String {
        switch option.apply {
        case .assign(let value): value
        case .activate(let catalogId, _, _): option.providerId == "local" ? "local/\(catalogId)" : catalogId
        }
    }

    /// Whether `option` is what the owner picked for `capabilityRole`. A model that the capability only inherits is not
    /// picked. A gateway that does not send its saved assignments still names the provider and model it uses.
    static func isPicked(_ option: PickerOption, capabilityRole: String, overview: ModelsOverview) -> Bool {
        if let settings = overview.modelSettings[capabilityRole] { return settings.assignment == assignment(of: option) }
        guard let display = overview.assignmentDisplays[capabilityRole], display.configured else { return false }
        return display.providerId == option.providerId && display.modelName == option.label
    }

    /// The host of a backend's address, with its port when the address names one.
    static func displayHost(_ url: String) -> String {
        guard let components = URLComponents(string: url), let host = components.host else { return url }
        return components.port.map { "\(host):\($0)" } ?? host
    }

    static func modelCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 model") : String(localized: "\(count) models")
    }

    /// What may be typed as a reasoning budget.
    static func budgetHint(_ control: ModelControl) -> String {
        let least = control.min.flatMap { $0 > 0 ? $0.formatted() : nil }
        switch (least, control.max?.formatted()) {
        case (let least?, let most?):
            return String(localized: "Between \(least) and \(most) tokens. Leave blank for the model's default.")
        case (let least?, nil):
            return String(localized: "At least \(least) tokens. Leave blank for the model's default.")
        case (nil, let most?):
            return String(localized: "Up to \(most) tokens. Leave blank for the model's default.")
        case (nil, nil):
            return String(localized: "In tokens. Leave blank for the model's default.")
        }
    }
}
