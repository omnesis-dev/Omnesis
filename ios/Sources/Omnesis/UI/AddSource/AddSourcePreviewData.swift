// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Invented sources and sign-ins for the previews and snapshots of adding one.
@MainActor
enum AddSourcePreviewData {
    static let studio = SourceOffer.Host(id: "dev-studio", name: "Studio desktop")
    static let laptop = SourceOffer.Host(id: "dev-laptop", name: "Travel laptop")

    static let mail = offer("example-mail", "Example Mail", "Messages, attachments and labels from Example Mail.") {
        $0.hasAuthFlow = true
        $0.acceptsAuthCode = true
        $0.credentials = credentials
    }

    static let notes = offer("example-notes", "Example Notes", "Notes kept in a folder of Markdown files.") {
        $0.authType = "local"
        $0.params = [
            SourceFormField(
                name: "path",
                label: "Notes folder",
                type: "path",
                isMemberScoped: true,
                required: true,
                placeholder: "~/Notes"
            ),
            SourceFormField(
                name: "layout",
                label: "Layout",
                type: "select",
                options: [.init(value: "flat", label: "One folder"), .init(value: "tree", label: "Nested folders")]
            ),
        ]
        $0.settings = [
            SourceSettingField(name: "ignore", kind: "list", label: "Folders to leave out", help: "One per line.", elementKind: "string"),
        ]
        $0.frameworkSettings = [
            SourceSettingField(name: "syncInterval", kind: "number", label: "Minutes between syncs", owner: "omnesis"),
        ]
    }

    static let catalogue = SourceCatalogue(
        offers: [
            mail, notes,
            offer("example-tasks", "Example Tasks", "Projects, lists and completed tasks.") { $0.singleInstance = true },
            offer("example-bank", "Example Bank", "Accounts and transactions.") { $0.experimental = true },
            offer("example-chat", "Example Chat", "Conversations from a linked phone.") {
                $0.singleInstance = true
                $0.multiDeviceMode = "handoff"
                $0.hosts = [studio]
            },
        ],
        sources: [
            source("example-mail:maya@example.com"), source("example-mail:team@example.org"),
            source("example-tasks:local"), source("example-chat:local", mode: "handoff"),
        ],
        devices: [
            HostDevice(
                id: studio.id,
                name: studio.name,
                kind: "collector",
                online: true,
                hostableSourceTypes: ["example-chat"],
                appliesSettings: true
            ),
            HostDevice(
                id: laptop.id,
                name: laptop.name,
                kind: "collector",
                online: true,
                hostableSourceTypes: ["example-chat"]
            ),
        ]
    )

    /// The same, with a third mail account that is paused.
    static let severalAccounts: SourceCatalogue = {
        var catalogue = Self.catalogue
        var archive = source("example-mail:archive@example.net")
        archive.enabled = false
        catalogue.sources.append(archive)
        return catalogue
    }()

    static let credentials = SourceCredentialsSpec(
        fileKey: "example-app",
        required: true,
        fields: [
            .init(name: "clientId", label: "Client ID", placeholder: "example-client"),
            .init(name: "clientSecret", label: "Client secret", secret: true),
        ],
        wizard: .init(
            intro: "Example Mail needs an app of your own before anyone can sign in. You create it **once**.",
            why: "The app belongs to you, so nobody else can read what it is allowed to.",
            estMinutes: 5,
            steps: [
                .init(
                    title: "Create the app",
                    body: "Open the developer page, choose **New app** and add this address:\n\n`https://gateway.example.org/auth/callback`",
                    url: "https://developer.example.com/apps"
                ),
                .init(title: "Copy its credentials", body: "They are on the app's **Keys** tab."),
            ]
        )
    )

    static let ask = CredentialsAsk(providerName: "Example Mail", spec: credentials, deviceName: studio.name)

    /// Asked for again after the provider turned them down.
    static let secondAsk: CredentialsAsk = {
        var again = ask
        again.opensOnFields = true
        return again
    }()

    /// A step with every return address the app has to know.
    static let listingAsk: CredentialsAsk = {
        var spec = credentials
        spec.wizard.steps[0].body = "Choose **New app**. Under **Return addresses**, add every address in this list:\n"
            + ways(current: .page).map { "`\($0.address)`" }.joined(separator: "\n")
            + "\n\nThey are the places Example Mail may send you back to after you sign in."
        return CredentialsAsk(providerName: "Example Mail", spec: spec, deviceName: studio.name)
    }()

    /// An app that takes one return address, for a gateway reached at two.
    static let choosingAsk: CredentialsAsk = {
        var spec = credentials
        spec.fields.append(.init(
            name: "returnAddress",
            label: "Return address",
            defaultValue: "https://study-computer.home.example.com/oauth/callback",
            hidden: true,
            options: [
                .init(value: "https://study-computer.home.example.com/oauth/callback", label: "study-computer.home.example.com"),
                .init(value: "https://signin.example.com/return", label: "signin.example.com"),
            ]
        ))
        spec.wizard.steps[0].body = "Choose **New app**. Under **Redirect address**, paste:\n\n`https://study-computer.home.example.com/oauth/callback`"
        spec.wizard.steps[0].choose = "returnAddress"
        return CredentialsAsk(providerName: "Example Mail", spec: spec, deviceName: studio.name)
    }()

    static let loopbackPage = SignInStep.page(.init(
        url: "https://accounts.example.com/authorize?client_id=example",
        title: "Sign in to Example Mail",
        instructions: "Choose the account to read, then allow access.",
        acceptsPaste: true,
        finishesOnCollector: true
    ))

    /// A sign-in that comes back to this phone by itself.
    static let returningPage = SignInStep.page(phonePage)

    static let phonePage: SignInStep.Page = {
        let url = "https://accounts.example.com/authorize?client_id=example&state=example-state"
            + "&redirect_uri=http%3A%2F%2Flocalhost%3A3999%2Fcallback"
        return .init(
            url: url,
            title: "Sign in to Example Mail",
            instructions: "Choose the account to read, then allow access.",
            acceptsPaste: true,
            finishesOnCollector: true,
            route: SignInRoute(authorizationUrl: url),
            ways: ways(current: .loopback)
        )
    }()

    /// The ways an invented provider may send people back.
    static func ways(current: ReturnWay.Via, passedOver: ReturnWay.Via? = nil) -> [ReturnWay] {
        let addresses: [(ReturnWay.Via, String)] = [
            (.loopback, "http://localhost:3999/callback"),
            (.gateway, "https://omnesis.example.com/oauth/callback"),
            (.page, "https://signin.example.com/return"),
        ]
        return addresses.map { via, address in
            ReturnWay(
                via: via,
                address: address,
                skip: ["all-but-\(via.rawValue)"],
                isCurrent: via == current,
                isPassedOver: via == passedOver
            )
        }
    }

    /// A sign-in that ends on the gateway, and could end elsewhere.
    static let gatewayPage: SignInStep.Page = {
        let url = "https://accounts.example.com/authorize?client_id=example"
        return .init(
            url: url,
            title: "Sign in to Example Mail",
            instructions: "Choose the account to read, then allow access.",
            acceptsPaste: true,
            finishesOnCollector: false,
            route: URL(string: url).map { .endsOnGateway(url: $0) },
            otherWay: ["example-way"],
            ways: ways(current: .gateway, passedOver: .page)
        )
    }()

    /// The same under a title that takes two lines.
    static let longTitledPage: SignInStep.Page = {
        var page = gatewayPage
        page.title = "Sign in to Example Mail and Calendar for Teams"
        return page
    }()

    /// The same from a computer that names no more than the next way.
    static let unlistedPage: SignInStep.Page = {
        var page = gatewayPage
        page.ways = []
        return page
    }()

    /// A sign-in whose return this phone cannot catch.
    static let uncaughtPage = SignInStep.Page(
        url: "https://accounts.example.com/authorize?client_id=example",
        title: "Sign in to Example Mail",
        instructions: "Choose the account to read, then allow access.",
        acceptsPaste: true,
        finishesOnCollector: true,
        ways: ways(current: .loopback)
    )

    /// Credentials the provider turned down.
    static let rejected = SourceSignIn.Problem(
        message: "Example Mail turned the client secret down.",
        remedy: "Copy it again from the app's Keys tab.",
        areCredentialsRejected: true
    )

    static let page = SignInStep.page(.init(
        url: "https://accounts.example.com/authorize?client_id=example",
        title: "Sign in to Example Mail",
        instructions: "Choose the account to read, then allow access.",
        acceptsPaste: false,
        finishesOnCollector: false
    ))

    static let scan = SignInStep.scan(.init(
        data: "example-pairing-payload-0001",
        title: "Link this computer",
        instructions: "In Example Chat, open **Linked devices**."
    ))

    static let fields: SignInStep = {
        var challenge = SignInChallenge(kind: "fields", title: "Connect your server")
        challenge.instructions = "Use an app password, not the one you sign in with."
        challenge.fields = [
            SourceFormField(name: "server", label: "Server", required: true, placeholder: "mail.example.com"),
            SourceFormField(name: "password", label: "App password", type: "secret", required: true),
        ]
        return .fields(.init(id: "question-1", challenge: challenge))
    }()

    static let code: SignInStep = {
        var challenge = SignInChallenge(kind: "code", title: "Enter the code")
        challenge.instructions = "Example Chat sent six digits to +1 (555) 010-0142."
        return .code(.init(id: "question-2", challenge: challenge))
    }()

    static let report = AddSourceReport(
        lines: [
            .init(title: AddSourceCopy.addedTitle("Example Mail"), detail: AddSourceCopy.connectedAs("maya@example.com")),
            .init(
                title: AddSourceCopy.refusedTitle("Example Mail (team@example.org)"),
                detail: AddSourceCopy.refusedExclusive("Travel laptop"),
                isRefusal: true
            ),
        ],
        notices: [.init(title: "History is partial", detail: "Example Mail only supplied the last two years.")],
        accessEndsAt: "2030-01-01T00:00:00.000Z"
    )

    static let newSource: AddSourceReport = {
        var report = AddSourceReport()
        report.add("Example Mail", account: "maya@example.com")
        return report
    }()

    static let renewedSource: AddSourceReport = {
        var report = AddSourceReport()
        report.renew("Example Mail", account: "maya@example.com")
        return report
    }()

    static let lapsed = SignInAgainGroup(
        providerType: "example-mail",
        accountId: "maya@example.com",
        deviceId: studio.id,
        sourceIds: ["example-mail:maya@example.com"],
        sourceType: "example-mail"
    )

    static let attention: SourceAttention = {
        var attention = SourceAttention()
        var lost = DeviceRecord(id: laptop.id, name: laptop.name, kind: "collector", pairedAt: 0, revokedAt: 1)
        lost.needsPairing = true
        attention.reconnects = [ReconnectGroup(device: lost, sourceIds: ["example-tasks:local"])]
        attention.lapsed = [lapsed]
        var expiring = lapsed
        expiring.providerType = "example-bank"
        expiring.accountId = "household"
        expiring.isExpiring = true
        expiring.expiresAt = SourceMoment.date("2030-03-01")
        attention.expiring = [expiring]
        attention.remediations = [RemediationGroup(
            deviceId: studio.id,
            remediation: SourceRemediation(
                summary: "Allow access to files",
                steps: ["Open **System Settings**.", "Choose **Privacy & Security**, then **Full Disk Access**."],
                executable: "/usr/local/bin/example-collector",
                restartRequired: true
            ),
            sourceIds: ["example-notes:local"]
        )]
        return attention
    }()

    static func flow(
        _ offer: SourceOffer,
        _ stage: AddSourceFlow.Stage,
        form: AddSourceForm? = nil,
        step: SignInStep? = nil
    )
        -> AddSourceFlow {
        let gateway = ScriptedAddSourceGateway(catalogue: catalogue)
        return AddSourceFlow(
            offer: offer,
            gateway: gateway,
            showing: stage,
            device: studio,
            form: form,
            signIn: step.map { SourceSignIn(gateway: gateway, showing: $0) }
        )
    }

    /// Signing in on this phone, once the page was opened, closed or came back.
    static func signingInHere(
        _ phase: SignInVisit.Phase = .notOpened,
        unsentCode: SourceSignIn.CaughtCode? = nil,
        isSending: Bool = false
    )
        -> AddSourceFlow {
        let gateway = ScriptedAddSourceGateway(catalogue: catalogue)
        return AddSourceFlow(
            offer: mail,
            gateway: gateway,
            showing: .signIn,
            device: studio,
            signIn: SourceSignIn(
                gateway: gateway,
                showing: returningPage,
                problem: unsentCode == nil || isSending ? nil : "The gateway could not be reached.",
                visit: phase,
                unsentCode: unsentCode,
                isSending: isSending
            )
        )
    }

    /// The notes form, filled in and turned down by the computer.
    static var notesForm: AddSourceForm {
        var form = AddSourceForm(adding: notes, on: catalogue.devices.first)
        form.values = ["path": "~/Missing", "layout": "flat"]
        form.problems = ["path": "There is no such folder on this computer."]
        return form
    }

    static func again(_ stage: SignInAgainFlow.Stage, step: SignInStep? = nil) -> SignInAgainFlow {
        let gateway = ScriptedAddSourceGateway(catalogue: catalogue)
        return SignInAgainFlow(
            group: lapsed,
            deviceName: studio.name,
            offer: mail,
            gateway: gateway,
            showing: stage,
            signIn: step.map { SourceSignIn(gateway: gateway, showing: $0) }
        )
    }

    static let store = AppStore.preview(deviceNames: [studio.id: studio.name, laptop.id: laptop.name])

    private static func offer(
        _ id: String,
        _ name: String,
        _ summary: String,
        _ change: (inout SourceOffer) -> Void
    )
        -> SourceOffer {
        var offer = SourceOffer(id: id, name: name, summary: summary, provider: .init(id: id, name: name))
        offer.hosts = [studio, laptop]
        change(&offer)
        return offer
    }

    private static func source(_ id: String, mode: String = "exclusive") -> ListedSource {
        ListedSource(
            id: id,
            type: sourceTypeOf(id),
            accountId: sourceAccountOf(id),
            deviceId: studio.id,
            multiDeviceMode: mode
        )
    }
}

/// One stage of adding a source, inside the navigation it is pushed on.
struct AddSourceStagePreview: View {
    let flow: AddSourceFlow

    var body: some View {
        NavigationStack { AddSourceFlowView(flow: flow) {} }
            .environment(AddSourcePreviewData.store)
            .omnesisColorScheme()
    }
}

/// The first step of a credentials guide.
struct CredentialsStepPreview: View {
    let ask: CredentialsAsk

    var body: some View {
        AddSourceScrollPreview {
            CredentialsWizardView(ask: ask, isSaving: false, problem: nil, startingAt: 0) { _ in }
        }
    }
}

/// A sign-in that did not come back, with its help open.
struct SignInStuckPreview: View {
    var page = AddSourcePreviewData.gatewayPage
    var phase = SignInVisit.Phase.closed
    var isPasting = false

    var body: some View {
        let signIn = SourceSignIn(gateway: ScriptedAddSourceGateway(), showing: .page(page), visit: phase)
        let machine = AddSourcePreviewData.studio.name
        AddSourceScrollPreview {
            SignInStepHeading(title: page.title, instructions: page.instructions)
                .environment(\.signInHeader, SignInHeader(offer: AddSourcePreviewData.mail))
            if page.waitsOnComputer(comesBack: true) {
                SignInOnComputer(signIn: signIn, page: page, machine: machine, isPasting: isPasting)
            } else {
                SignInHere(signIn: signIn, page: page, machine: machine, isStuck: true, isPasting: isPasting)
            }
        }
    }
}

private struct AddSourceScrollPreview<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.lg) { content() }.padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .environment(AddSourcePreviewData.store)
        .omnesisColorScheme()
    }
}

struct AddSourceCataloguePreview: View {
    @State var filter = ""
    var catalogue = AddSourcePreviewData.catalogue

    var body: some View {
        NavigationStack {
            AddSourceCatalogueList(catalogue: catalogue, filter: $filter, phoneSources: {}, onConnect: {}, onDevices: {}, onPick: { _ in })
                .background(Theme.bgPrimary.ignoresSafeArea())
                .navigationTitle(AddSourceCopy.title)
                .navigationBarTitleDisplayMode(.inline)
        }
        .environment(AddSourcePreviewData.store)
        .omnesisColorScheme()
    }
}

struct AddedSourcesPreview: View {
    var body: some View {
        NavigationStack {
            AddedSourcesView(
                offer: AddSourcePreviewData.mail, catalogue: AddSourcePreviewData.severalAccounts, onAddAnother: {}, onDone: {}
            )
        }
        .environment(AddSourcePreviewData.store)
        .omnesisColorScheme()
    }
}

struct SourceAttentionPreview: View {
    var isOpen = false

    var body: some View {
        let attention = AddSourcePreviewData.attention
        ScrollView {
            SourceAttentionSection(
                attention: attention,
                store: AddSourcePreviewData.store,
                signingIn: .constant(nil),
                reconnecting: .constant(nil),
                initiallyOpen: isOpen ? Set(
                    attention.reconnects.map(\.id) + (attention.lapsed + attention.expiring).map(\.id)
                        + attention.remediations.map(\.id)
                ) : []
            )
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .environment(AddSourcePreviewData.store)
        .omnesisColorScheme()
    }
}

#Preview("Catalogue") { AddSourceCataloguePreview() }
#Preview("No collector") { AddSourceCataloguePreview(catalogue: SourceCatalogue()) }
#Preview("Pick a computer") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(
        AddSourcePreviewData.mail, .pickComputer([AddSourcePreviewData.studio, AddSourcePreviewData.laptop])
    ))
}

#Preview("Form") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(
        AddSourcePreviewData.notes, .form, form: AddSourcePreviewData.notesForm
    ))
}

#Preview("Sign in here") { AddSourceStagePreview(flow: AddSourcePreviewData.signingInHere()) }
#Preview("Page closed") { AddSourceStagePreview(flow: AddSourcePreviewData.signingInHere(.closed)) }
#Preview("Finish on the computer") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(
        AddSourcePreviewData.mail, .signIn, step: AddSourcePreviewData.loopbackPage
    ))
}

#Preview("Credentials") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .credentials(AddSourcePreviewData.ask)))
}

#Preview("Credentials step") { CredentialsStepPreview(ask: AddSourcePreviewData.ask) }
#Preview("Credentials choice") { CredentialsStepPreview(ask: AddSourcePreviewData.choosingAsk) }
#Preview("Credentials addresses") { CredentialsStepPreview(ask: AddSourcePreviewData.listingAsk) }
#Preview("Credentials refused") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .signInFailed(AddSourcePreviewData.rejected)))
}

#Preview("Credentials again") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .credentials(AddSourcePreviewData.secondAsk)))
}

#Preview("Declined") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .signInFailed(.declined)))
}

#Preview("Ways to come back") { SignInStuckPreview() }
#Preview("Ways, not listed") { SignInStuckPreview(page: AddSourcePreviewData.unlistedPage) }
#Preview("Ways, pasting") { SignInStuckPreview(isPasting: true) }
#Preview("On the computer") { SignInStuckPreview(page: AddSourcePreviewData.uncaughtPage) }
#Preview("On the computer, pasting") { SignInStuckPreview(page: AddSourcePreviewData.uncaughtPage, isPasting: true) }

#Preview("Report") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .done(AddSourcePreviewData.report)))
}

#Preview("Added") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .done(AddSourcePreviewData.newSource)))
}

#Preview("Renewed") {
    AddSourceStagePreview(flow: AddSourcePreviewData.flow(AddSourcePreviewData.mail, .done(AddSourcePreviewData.renewedSource)))
}

#Preview("Sign in again") {
    SignInAgainView(
        flow: AddSourcePreviewData.again(.signIn, step: AddSourcePreviewData.page), sourceNames: ["Example Mail"]
    ).environment(AddSourcePreviewData.store)
}

#Preview("Needs attention") { SourceAttentionPreview() }
#endif
