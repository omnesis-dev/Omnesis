// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of the connect guide. Command names, paths and product names stay as they are in every language.
enum AgentConnectCopy {
    // MARK: Commands

    static let installPlugin = String(localized: "Install the plugin (recommended)")
    static let onlyAddServer = String(localized: "Only add the server")
    static let addServer = String(localized: "Add the server")
    static let addSkills = String(localized: "Then add the skills that teach Codex to use Omnesis (recommended)")
    static let omnesisMissing = String(localized: "Omnesis not installed there")
    static let omnesisInstalled = String(localized: "Omnesis CLI installed")

    static func pasteInto(_ name: String) -> String {
        String(localized: "Paste this into \(name)")
    }

    // MARK: Notes

    static let claudeCodeNote =
        String(
            localized: """
            Then run /mcp in Claude Code, select omnesis and choose Authenticate. The plugin adds the same server plus skills that \
            teach Claude to use Omnesis.
            """
        )
    static let claudeCodeHeadless =
        String(
            localized: """
            Claude Code prints a sign-in link. Open it on a device with a browser and approve, then paste the address that browser \
            lands on into Claude Code, even if the page does not load.
            """
        )
    static let codexNote =
        String(
            localized: """
            Needs Codex 0.147 or later: check with codex --version, and run codex update if it is older. Codex opens the sign-in as \
            soon as you add the server. Start a new thread afterwards.
            """
        )
    static let codexHeadless =
        String(
            localized: """
            Once Codex says the server is added, press Ctrl+C and sign in with the command below: open the link it prints on a device \
            with a browser, approve, then paste the address that browser lands on, even if the page does not load.
            """
        )
    static let chatGPTNote =
        String(
            localized: """
            In ChatGPT on the web, turn on developer mode and create an app for a remote MCP server with this address and OAuth \
            authentication.
            """
        )
    static let claudeNote =
        String(
            localized: """
            On claude.ai or in the Claude desktop app, open Customize → Connectors and add a custom connector with this address.
            """
        )
    static let antigravityNote =
        String(
            localized: """
            Then run /mcp in Antigravity CLI, select omnesis and choose Authenticate. After you approve in the browser, copy the code \
            it shows and paste it into Antigravity.
            """
        )

    static func harnessNote(_ name: String) -> String {
        String(localized: "Run it on the computer that runs \(name). It restarts \(name) once the plugin is installed, asking first.")
    }

    // MARK: Reaching the gateway

    static func reachable(_ name: String) -> String {
        String(localized: "\(name) connects over the Internet, and this address is reachable from there.")
    }

    static func mustBeReachable(_ name: String) -> String {
        String(localized: "\(name) connects over the Internet, so this address must be reachable from there.")
    }

    static func mustBeReachableOn443(_ name: String) -> String {
        String(localized: "\(name) connects over the Internet, so this address must be reachable from there on port 443.")
    }

    static func cannotUse(_ name: String) -> String {
        String(localized: "\(name) connects over the Internet, so it cannot use this address.")
    }

    static func tailscaleToPair(_ name: String) -> String {
        String(localized: """
        Connect Tailscale on the computer that runs \(name) first: this address pairs a machine only on your Tailscale network.
        """)
    }

    static func tailscaleToConnect(_ name: String) -> String {
        String(localized: """
        Connect Tailscale on the computer that runs \(name) first: this address answers only on your Tailscale network.
        """)
    }

    static let publish = String(localized: "Give this gateway a public address in Settings, Connectivity.")
    static let pickAnother = String(localized: "Go back and pick another address.")
}

extension AgentLocation {
    var title: String {
        switch self {
        case .machine: String(localized: "On the gateway's computer")
        case .home: String(localized: "At home")
        case .away: String(localized: "Somewhere else")
        }
    }

    var detail: String {
        switch self {
        case .machine: String(localized: "Where this gateway runs.")
        case .home: String(localized: "Another computer on the same network.")
        case .away: String(localized: "Another network, or a hosted app such as ChatGPT.")
        }
    }
}

extension AgentAddress {
    /// Who can reach the address, as the list of addresses names it.
    var label: String {
        switch kind {
        case .relay(.off): String(localized: "Omnesis address, turned off")
        case .relay(.checking): String(localized: "Omnesis address, being checked")
        case .relay(.disconnected): String(localized: "Omnesis address, not connected")
        case .relay(.unreachable): String(localized: "Omnesis address, not reachable")
        case .relay: String(localized: "Omnesis address")
        case .tailscale: String(localized: "Tailscale public address")
        case .tailnet: String(localized: "Tailscale network only")
        case .published, .own: String(localized: "Your public address")
        case .network: String(localized: "This network only")
        case .machine: String(localized: "The gateway's computer only")
        }
    }
}

extension AgentMachineProblem {
    var message: String {
        switch self {
        case .portInUse(let port, let needsTrust):
            [
                String(
                    localized: """
                    The address that needs no certificate couldn't start: port \(port) is in use by another program. Set \
                    gateway.localMcp.port to a free port in the gateway's configuration, then restart the gateway.
                    """
                ),
                needsTrust
                    ? String(localized: "Until then this address needs a certificate step that not every agent supports.")
                    : nil,
            ].compactMap(\.self).joined(separator: " ")
        case .failed(let port):
            String(
                localized: """
                The address that needs no certificate couldn't start on port \(port). The gateway's log says why. Setting \
                gateway.localMcp.port in its configuration moves it.
                """
            )
        case .container:
            String(localized: "This gateway runs in a container, so the address that needs no certificate isn't available.")
        case .starting:
            String(localized: "The address that needs no certificate is still starting.")
        case .off:
            String(localized: """
            The address that needs no certificate is turned off by gateway.localMcp.enabled in the gateway's configuration.
            """)
        }
    }
}

extension AgentRelayAddress.State {
    fileprivate var problem: String {
        switch self {
        case .off: String(localized: "Remote access is turned off.")
        case .checking: String(localized: "This gateway's Omnesis address is still being checked.")
        case .unreachable: String(localized: "This gateway's Omnesis address could not be reached.")
        case .none, .notConnected, .ready, .disconnected: String(localized: "Remote access is not connected right now.")
        }
    }
}

extension AgentTailscaleDevice.State {
    fileprivate var problem: String {
        switch self {
        case .starting: String(localized: "This address's public access is still opening.")
        case .refused: String(localized: "Tailscale is not letting this address be public yet.")
        case .none, .on, .off: String(localized: "This address only answers on your Tailscale network.")
        }
    }
}

/// What a blocked agent's screen says: what is wrong, and what to do about it.
struct AgentBlockText: Equatable {
    /// The settings page that can put it right.
    enum Fix { case connectivity, account }

    let title: String
    let detail: String
    let remedy: String
    var fix: Fix?
}

extension AgentBlock {
    func text(name: String) -> AgentBlockText {
        switch self {
        case .relay(let state, let another):
            .init(
                title: state.problem,
                detail: String(localized: "This address does not answer right now."),
                remedy: another
                    ? AgentConnectCopy.pickAnother
                    : String(localized: "Check remote access under Omnesis account in Settings."),
                fix: another ? nil : .account
            )
        case .tailnet(let state, let another):
            internet(name, title: state.problem, another: another)
        case .privateAddress(let another):
            internet(name, title: String(localized: "This address is private."), another: another)
        case .port(let port, let another):
            .init(
                title: String(localized: "This address uses port \(String(port))."),
                detail: String(localized: "\(name) connects only on the standard HTTPS port, 443."),
                remedy: another ? AgentConnectCopy.pickAnother : AgentConnectCopy.publish,
                fix: another ? nil : .connectivity
            )
        case .certificatePending:
            .init(
                title: String(localized: "This address is still getting its trusted certificate."),
                detail: String(
                    localized: "\(name) can connect once the gateway has it, usually within a minute. This page checks again by itself."
                ),
                remedy: ""
            )
        case .certificate(let selfSigned):
            .init(
                title: String(localized: "This gateway's certificate is not publicly trusted."),
                detail: selfSigned
                    ? String(
                        localized: """
                        \(name) cannot trust a self-signed certificate, so it cannot connect to this gateway until the gateway serves \
                        another one.
                        """
                    )
                    : String(localized: "\(name) only accepts a certificate from an authority it trusts."),
                remedy: String(localized: "Give the gateway a Tailscale certificate or use a domain of your own."),
                fix: .connectivity
            )
        case .homeCertificate(let reason, let machineIsPlain):
            .init(
                title: String(localized: "\(name) can't connect over your home network."),
                detail: reason.message,
                remedy: machineIsPlain
                    ? String(
                        localized: """
                        Run it on the gateway's computer instead, where it needs no certificate, or reach this gateway from away.
                        """
                    )
                    : String(localized: "Reach this gateway from away, through an address set up in Settings, Connectivity."),
                fix: machineIsPlain ? nil : .connectivity
            )
        case .unnamed(let host, let remedy):
            .init(
                title: String(localized: "\(name) refuses to connect to this address."),
                detail: String(localized: "The gateway's certificate doesn't name \(host)."),
                remedy: remedy.message,
                fix: remedy == .certificate ? .connectivity : nil
            )
        }
    }

    private func internet(_ name: String, title: String, another: Bool) -> AgentBlockText {
        .init(
            title: title,
            detail: AgentConnectCopy.cannotUse(name),
            remedy: another ? AgentConnectCopy.pickAnother : AgentConnectCopy.publish,
            fix: another ? nil : .connectivity
        )
    }
}

extension UnnamedAddressRemedy {
    fileprivate var message: String {
        switch self {
        case .pickAnother: AgentConnectCopy.pickAnother
        case .elsewhere: String(localized: "Choose Somewhere else to use an address the certificate names.")
        case .certificate: String(localized: "Give the gateway a certificate that names this address.")
        }
    }
}

extension HomeCertificateReason {
    fileprivate var message: String {
        switch self {
        case .replacesAuthorities:
            String(
                localized: """
                Its setting for trusting another certificate may replace the authorities it already trusts and cut it off from its own \
                service, so Omnesis doesn't offer it for another computer yet.
                """
            )
        case .selfSigned:
            String(localized: "It can't trust a self-signed certificate, which is what this gateway serves there.")
        case .unknownAuthority:
            String(
                localized: """
                It accepts only a certificate that an authority it knows issued for the address it connects to, and this gateway \
                has none for its home addresses.
                """
            )
        }
    }
}
