// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Whatever a running sign-in asks for, drawn from the kind of step and the
/// source's own words.
struct SignInStepView: View {
    let signIn: SourceSignIn
    let providerName: String
    /// The computer the source runs on.
    let machine: String?
    let widgetOrigins: SourceOffer.WidgetOrigins
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
            if signIn.isReconnecting {
                AddSourceNote(tone: .warning, text: AddSourceCopy.reconnecting)
            }
            step
            if let status = signIn.status { AddSourceLead(text: status) }
            if let note = signIn.note { AddSourceWorking(text: note) }
            if let problem = signIn.answerProblem { AddSourceNote(tone: .danger, text: problem) }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                signIn.readNow()
                Task { await signIn.visit.enterForeground() }
            case .background: signIn.visit.enterBackground()
            default: break
            }
        }
        // The sign-in page opened in another browser ends here too.
        .onOpenURL { signIn.receive($0) }
    }

    @ViewBuilder
    private var step: some View {
        switch signIn.step {
        case .starting:
            AddSourceWorking(text: AddSourceCopy.starting)
        case .waiting(let message):
            AddSourceWorking(text: message ?? AddSourceCopy.waiting)
        case .finishing(let message):
            AddSourceWorking(text: message ?? AddSourceCopy.codeSubmitted)
        case .page(let page):
            SignInPageStep(signIn: signIn, page: page, providerName: providerName, machine: machine).id(page.url)
        case .scan(let code):
            SignInScanStep(code: code, providerName: providerName)
        case .code(let question):
            SignInCodeStep(signIn: signIn, question: question).id(question.id)
        case .fields(let question):
            SignInFieldsStep(signIn: signIn, question: question).id(question.id)
        case .widget(let widget):
            SourceWidgetStep(signIn: signIn, widget: widget, origins: widgetOrigins)
        case .unsupported(let title, let instructions):
            SignInStepHeading(title: title.isEmpty ? nil : title, instructions: instructions)
            AddSourceNote(tone: .warning, text: AddSourceCopy.unsupportedStep)
        }
    }
}

/// The source's own title and instructions above a step.
struct SignInStepHeading: View {
    let title: String?
    let instructions: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let title {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            if let instructions { MarkdownView(text: instructions, bodySize: 15) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A page to sign in on, in a browser.
private struct SignInPageStep: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let providerName: String
    let machine: String?
    @State private var pastes = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        SignInStepHeading(
            title: page.title ?? AddSourceCopy.completeProvider(providerName),
            instructions: page.instructions
        )
        if page.route != nil, signIn.comesBack {
            SignInHere(signIn: signIn, page: page, machine: machine ?? AddSourceCopy.loopbackMachine)
        } else if page.finishesOnCollector {
            LoopbackHandover(signIn: signIn, page: page, machine: machine ?? AddSourceCopy.loopbackMachine)
        } else {
            Button(AddSourceCopy.openSignIn) {
                if let url = URL(string: page.url), SignInAddress.isWebPage(page.url) { openURL(url) }
            }
            .buttonStyle(GroupedConfirmButtonStyle())
            AddSourceLead(text: AddSourceCopy.returnHere)
            if page.acceptsPaste || page.otherWay != nil {
                AddSourceFold(title: AddSourceCopy.notBack, isOpen: $pastes) {
                    if page.acceptsPaste { SignInPasteForm(signIn: signIn) }
                    if page.otherWay != nil { SignInAnotherWay(signIn: signIn) }
                }
            }
        }
    }
}

/// Leaves this page for one that ends somewhere else.
private struct SignInAnotherWay: View {
    let signIn: SourceSignIn

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            AddSourceLead(text: AddSourceCopy.anotherWayWhen)
            Button(AddSourceCopy.anotherWay) { signIn.signInAnotherWay() }
                .frame(maxWidth: .infinity, minHeight: Theme.tapTarget)
                .tint(Theme.accent)
        }
    }
}

/// A sign-in that opens over the app and comes back by itself.
struct SignInHere: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    @State var isStuck = false
    @State private var goesElsewhere = false

    var body: some View {
        switch signIn.visit.phase {
        case .notOpened, .closed:
            let isClosed = signIn.visit.phase == .closed
            AddSourceLead(text: isClosed ? AddSourceCopy.pageClosed : AddSourceCopy.pageOpensHere)
            Button(isClosed ? AddSourceCopy.openAgain : AddSourceCopy.openSignIn) {
                Task { await signIn.openPage() }
            }
            .buttonStyle(GroupedConfirmButtonStyle())
        case .open:
            AddSourceWorking(text: AddSourceCopy.waiting)
        case .back:
            if signIn.unsentCode != nil, !signIn.isSending {
                Button(AddSourceCopy.tryAgain) { Task { await signIn.sendCaughtCode() } }
                    .buttonStyle(GroupedConfirmButtonStyle())
            }
        }
        AddSourceFold(title: AddSourceCopy.notBack, isOpen: $isStuck) {
            SignInByHand(signIn: signIn, page: page, machine: machine, opening: AddSourceCopy.openInBrowser)
            if page.otherWay != nil { SignInAnotherWay(signIn: signIn) }
        }
        if page.finishesOnCollector {
            AddSourceFold(title: AddSourceCopy.signInElsewhere(machine), isOpen: $goesElsewhere) {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    AddSourceLead(text: AddSourceCopy.loopbackScreenWaits(machine))
                    SignInLink(url: page.url, isMain: false)
                }
            }
        }
    }
}

/// Opens the page in the phone's browser and takes the last address by hand.
private struct SignInByHand: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    /// What the button that opens the page says.
    let opening: String
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            AddSourceLead(text: lead)
            Button(opening) {
                if let address { openURL(address) }
            }
            .buttonStyle(GroupedSecondaryButtonStyle())
            if page.acceptsPaste { SignInPasteForm(signIn: signIn) }
        }
    }

    private var lead: String {
        if !page.finishesOnCollector { return AddSourceCopy.returnHere }
        return page.acceptsPaste ? AddSourceCopy.continueHerePaste(machine) : AddSourceCopy.continueHereOpen(machine)
    }

    private var address: URL? {
        if let route = page.route { return route.opening }
        return SignInAddress.isWebPage(page.url) ? URL(string: page.url) : nil
    }
}

/// Takes the sign-in's link to another computer.
private struct SignInLink: View {
    let url: String
    let isMain: Bool
    @State private var isCopied = false

    var body: some View {
        if isMain {
            copy.buttonStyle(GroupedConfirmButtonStyle())
        } else {
            copy.buttonStyle(GroupedSecondaryButtonStyle())
        }
        ShareLink(item: url) { Text(AddSourceCopy.shareLink) }
            .buttonStyle(GroupedSecondaryButtonStyle())
        if isCopied {
            Label(AddSourceCopy.linkCopied, systemImage: "checkmark")
                .font(.footnote)
                .foregroundStyle(Theme.success)
        }
    }

    private var copy: some View {
        Button(AddSourceCopy.copyLink) {
            UIPasteboard.general.string = url
            isCopied = true
        }
    }
}

/// A sign-in whose last page only loads on the collector's own computer: the
/// link goes there, and this screen waits. Going on here stays possible.
private struct LoopbackHandover: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    @State private var continuesHere = false

    var body: some View {
        AddSourceNote(
            tone: .warning,
            title: AddSourceCopy.loopbackTitle(machine),
            text: AddSourceCopy.loopbackScreenWaits(machine)
        )
        SignInLink(url: page.url, isMain: true)
        AddSourceWorking(text: AddSourceCopy.loopbackWaiting(machine))
        AddSourceFold(title: AddSourceCopy.continueHere, isOpen: $continuesHere) {
            SignInByHand(signIn: signIn, page: page, machine: machine, opening: AddSourceCopy.openHere)
        }
        if page.otherWay != nil { SignInAnotherWay(signIn: signIn) }
    }
}

/// Takes the address of the browser's last page, or the code in it.
private struct SignInPasteForm: View {
    let signIn: SourceSignIn
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            AddSourceGroup([0], id: \.self) { _ in
                AddSourceTextInput(label: AddSourceCopy.pasteLabel, placeholder: AddSourceCopy.pastePlaceholder, text: $text)
                    .submitLabel(.send)
                    .onSubmit(send)
            }
            Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.submitCode, action: send)
                .buttonStyle(GroupedSecondaryButtonStyle())
                .disabled(signIn.isSending || text.trimmed.isEmpty)
        }
    }

    private func send() {
        Task { await signIn.submitCode(text) }
    }
}

/// A code another app has to scan.
private struct SignInScanStep: View {
    let code: SignInStep.Code
    let providerName: String

    var body: some View {
        SignInStepHeading(
            title: code.title ?? AddSourceCopy.scanWith(providerName),
            instructions: code.instructions ?? (code.title == nil ? AddSourceCopy.linkedDevices(providerName) : nil)
        )
        QRCodeView(payload: code.data, side: 240)
            .accessibilityLabel(code.title ?? AddSourceCopy.scanWith(providerName))
            .frame(maxWidth: .infinity)
        AddSourceLead(text: AddSourceCopy.qrSamePhone)
        if let image = QRCodeImage.make(from: code.data) {
            let picture = Image(uiImage: image)
            ShareLink(
                item: picture,
                preview: SharePreview(code.title ?? AddSourceCopy.scanWith(providerName), image: picture)
            ) { Text(AddSourceCopy.shareCode) }
                .buttonStyle(GroupedSecondaryButtonStyle())
        }
        Button(AddSourceCopy.copyCode) { UIPasteboard.general.string = code.data }
            .frame(maxWidth: .infinity, minHeight: 44)
            .tint(Theme.accent)
    }
}

/// A code the provider sent the person.
private struct SignInCodeStep: View {
    let signIn: SourceSignIn
    let question: SignInStep.Question
    @State private var code: String
    @State private var problem: String?

    init(signIn: SourceSignIn, question: SignInStep.Question) {
        self.signIn = signIn
        self.question = question
        _code = State(initialValue: question.challenge.prefill["code"] ?? "")
    }

    var body: some View {
        SignInStepHeading(title: question.challenge.title, instructions: question.challenge.instructions)
        AddSourceGroup([0], id: \.self) { _ in
            VStack(alignment: .leading, spacing: 6) {
                TextField(question.challenge.title, text: $code)
                    .font(.title3.monospacedDigit())
                    .textContentType(.oneTimeCode)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onSubmit(send)
                if let problem { AddSourceProblem(text: problem) }
            }
        }
        Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.proceed, action: send)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(signIn.isSending || code.trimmed.isEmpty)
    }

    private func send() {
        let code = code.trimmed
        guard !code.isEmpty else { return }
        guard code.matches(pattern: question.challenge.pattern) else {
            problem = question.challenge.patternHint ?? AddSourceCopy.paramInvalid
            return
        }
        problem = nil
        Task { await signIn.answer(question, with: ["code": code]) }
    }
}

/// Values the provider wants typed in.
private struct SignInFieldsStep: View {
    let signIn: SourceSignIn
    let question: SignInStep.Question
    @State private var values: [String: String]
    @State private var problems: [String: String] = [:]

    init(signIn: SourceSignIn, question: SignInStep.Question) {
        self.signIn = signIn
        self.question = question
        _values = State(initialValue: question.challenge.prefill)
    }

    var body: some View {
        SignInStepHeading(title: question.challenge.title, instructions: question.challenge.instructions)
        AddSourceGroup(question.challenge.fields) { field in
            SourceFormFieldRow(
                field: field,
                value: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }),
                problem: problems[field.name]
            )
        }
        Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.proceed, action: send)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(signIn.isSending)
    }

    private func send() {
        problems = question.challenge.fields.reduce(into: [:]) { problems, field in
            let value = (values[field.name] ?? "").trimmed
            if field.required, value.isEmpty {
                problems[field.name] = AddSourceCopy.paramRequired(field.label)
            } else if !value.isEmpty, !value.matches(pattern: field.pattern) {
                problems[field.name] = field.patternHint ?? AddSourceCopy.paramInvalid
            }
        }
        guard problems.isEmpty else { return }
        Task { await signIn.answer(question, with: values) }
    }
}

/// A sign-in that did not go through, and what can be done about it.
struct SignInFailedView: View {
    let problem: SourceSignIn.Problem
    let canChangeCredentials: Bool
    let host: any SignInHost

    var body: some View {
        AddSourceNote(
            tone: .danger,
            title: problem.message,
            details: [problem.remedy, problem.wait.map(AddSourceCopy.tryAgainIn)].compactMap { $0 }
        )
        Button(AddSourceCopy.signInAgain) { host.retrySignIn() }
            .buttonStyle(GroupedConfirmButtonStyle())
        if canChangeCredentials {
            Button(AddSourceCopy.useDifferentCreds) { host.changeCredentials() }
                .buttonStyle(GroupedSecondaryButtonStyle())
        }
    }
}
#endif
