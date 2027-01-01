// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Why a model cannot be used, in the app's own words where the gateway names the reason.
enum ModelReason {
    /// A reason without a code known here, as an older gateway sends, is shown as it came. Nil when there is none.
    static func text(_ reason: String?, code: String?) -> String? {
        switch code {
        case "service_removed":
            String(localized: "The service this used was removed. Choose another model.")
        case "api_key_missing":
            String(localized: "The key for this service is missing. Add it again, or choose another model.")
        case "model_not_downloaded":
            String(localized: "This model isn’t downloaded. Download it, or choose another model.")
        case "remote_inference_disabled":
            String(localized: "This needs an outside AI service, and those are turned off. Turn them on, or choose another model.")
        default:
            reason?.isEmpty == false ? reason : nil
        }
    }
}

extension ResolvedAssignment {
    public var plainReason: String? {
        ModelReason.text(reason, code: reasonCode)
    }

    /// Whether `plainReason` is the app's own sentence, which says what the owner must do
    /// next. Nothing goes on by itself until then.
    public var saysWhatToDo: Bool {
        ModelReason.text(nil, code: reasonCode) != nil
    }
}

extension ImageSearchStatus {
    public var plainReason: String? {
        ModelReason.text(reason, code: reasonCode)
    }

    /// As for an assignment.
    public var saysWhatToDo: Bool {
        ModelReason.text(nil, code: reasonCode) != nil
    }
}

extension ImageCaptionsStatus {
    public var plainReason: String? {
        ModelReason.text(reason, code: reasonCode)
    }

    /// As for an assignment.
    public var saysWhatToDo: Bool {
        ModelReason.text(nil, code: reasonCode) != nil
    }
}
