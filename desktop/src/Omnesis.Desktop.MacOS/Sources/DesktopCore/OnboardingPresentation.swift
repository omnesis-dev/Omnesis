// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension DesktopState {
    public var waitingForLocalLibrary: Bool {
        phase == .waiting && mode == "home" && retired != true && stopped != true
    }

    /// The library's computer did not answer, and nothing else is asked of the person.
    public var answersLate: Bool {
        phase == .waiting && stopped != true && retired != true && pending == nil && pendingSignIn == nil
    }

    /// Which library this is, and this Mac's part in it. Nil until both are known.
    public var libraryIdentity: String? {
        guard let mode, let installationId else { return nil }
        return mode + " " + installationId
    }

    /// Why the library on this Mac does not start, in the owner's words. A reason this version does
    /// not know is nil: the library is then shown as still starting.
    public var startProblem: DesktopStartProblem? {
        waitingForLocalLibrary ? startFailure.flatMap(DesktopStartProblem.init(rawValue:)) : nil
    }

    /// The key of the library kept on this Mac is gone: only a saved recovery key opens it again.
    public var libraryKeyMissing: Bool {
        phase == .error && mode == "home" && keyMissing == true && retired != true
    }

    /// The key to this Mac's saved connection is gone. The library elsewhere is untouched.
    public var connectionKeyMissing: Bool {
        phase == .error && mode == "joined" && keyMissing == true && retired != true
    }

    public var missingKeyTitle: String? {
        libraryKeyMissing ? "Your library’s key is missing" : connectionKeyMissing ? "Connect this Mac again" : nil
    }

    /// A missing mode is the sidecar's observed no-install choice, not an installed joined library.
    public var canChangeUnpreparedChoice: Bool {
        phase == .waiting && mode == nil && retired != true && pending == nil
    }
}

/// What keeps a library on this Mac from starting. It starts by itself once that is gone.
public enum DesktopStartProblem: String, Sendable {
    case settings, damaged, forbidden, full, newer

    public var title: String {
        switch self {
        case .damaged: "Your library is damaged"
        case .settings: "Your library’s settings are damaged"
        case .forbidden: "Omnesis can’t save in your library’s folder"
        case .full: "There isn’t enough free space on this Mac"
        case .newer: "Your library needs a newer version of Omnesis"
        }
    }

    public var message: String {
        switch self {
        case .damaged:
            "Omnesis can’t read its database. Nothing was changed. Restore a backup to use your library again."
        case .settings:
            "Omnesis can’t read the file omnesis.json in your library’s folder, so it doesn’t start with the wrong settings. "
                + "Repair that file, or restore a backup."
        case .forbidden:
            "Check that you may change the folder and that its disk isn’t read-only. Your library then starts by itself."
        case .full: "Free up some space. Your library then starts by itself."
        case .newer:
            "A newer version of Omnesis has already used this library. Install the latest version on this Mac. "
                + "Your library stays as it is."
        }
    }

    /// Whether a backup brings the library back.
    public var restores: Bool {
        self == .damaged || self == .settings
    }
}

extension DesktopState.Signup {
    public var readableTermsURL: URL? {
        guard let acmeTermsUrl, acmeTermsUrl.scheme == "https", acmeTermsUrl.host != nil,
              acmeTermsUrl.user == nil, acmeTermsUrl.password == nil else { return nil }
        return acmeTermsUrl
    }
}
