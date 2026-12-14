// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How long to wait before asking the gateway again for something it is still working out: the wait it asks for,
/// kept between half a second and fifteen seconds, or, when it names none, two seconds at first and longer each
/// time, fifteen at most.
public func scopeRetryDelay(retryAfterMs: Int?, attempt: Int) -> Duration {
    if let retryAfterMs { return .milliseconds(min(15000, max(500, retryAfterMs))) }
    return .seconds(min(15, 2 * max(1, attempt)))
}

/// The row that offers typing what the list does not offer, naming only what the source accepts:
/// "Add an email, domain or phone number".
public func scopeAddIdentifierTitle(_ types: [String]) -> String {
    switch (types.contains("email"), types.contains("domain"), types.contains("phone")) {
    case (true, true, true): String(localized: "Add an email, domain or phone number")
    case (true, true, false): String(localized: "Add an email or domain")
    case (true, false, true): String(localized: "Add an email or phone number")
    case (false, true, true): String(localized: "Add a domain or phone number")
    case (true, false, false): String(localized: "Add an email")
    case (false, true, false): String(localized: "Add a domain")
    case (false, false, true): String(localized: "Add a phone number")
    case (false, false, false): String(localized: "Add a match")
    }
}

/// What an address typed by hand is called, by its type: "Phone number", "Domain" or "Email address".
public func scopeIdentifierTypeName(_ type: String) -> String {
    switch type {
    case "phone": String(localized: "Phone number")
    case "domain": String(localized: "Domain")
    default: String(localized: "Email address")
    }
}

/// The words beside the spinner while the gateway is still counting.
let scopeCountingText = String(localized: "Counting…")

/// A filter's counts, asked for again while the gateway works them out; nil when it is still counting after
/// several tries or the task is cancelled.
func scopeSettledPreview(_ policy: ScopePolicy, client: AccessClient, attempts: Int = 8) async throws -> ScopePreview? {
    for attempt in 1 ... attempts {
        switch try await client.scopePreview(policy) {
        case .ready(let preview): return preview
        case .pending(let retryAfterMs):
            try await Task.sleep(for: scopeRetryDelay(retryAfterMs: retryAfterMs, attempt: attempt))
        }
    }
    return nil
}

/// Said under a filter that names more entries than the gateway holds.
public let scopeFilterLimitMessage = String(localized: "A filter can include at most \(scopeFilterMaxEntries) items.")
