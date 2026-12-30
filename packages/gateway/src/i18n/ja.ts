// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const ja: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "サインインを受け付けました",
  "oauth.callback.headingCancelled": "サインインをキャンセルしました",
  "oauth.callback.headingError": "サインインは完了しませんでした",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "このページを閉じて、Omnesisに戻ってください。",
  "oauth.callback.error.access_denied": "何も接続されていません。",
  "oauth.callback.error.invalid_request":
    "OAuthプロバイダは、リクエストの形式が不正として拒否しました。",
  "oauth.callback.error.invalid_client": "OAuthクライアントの認証情報の設定が誤っています。",
  "oauth.callback.error.invalid_grant": "認可グラントが拒否されました。",
  "oauth.callback.error.unauthorized_client":
    "OAuthクライアントはこのグラントタイプを許可されていません。",
  "oauth.callback.error.unsupported_response_type":
    "OAuthプロバイダは、要求されたレスポンスタイプに対応していません。",
  "oauth.callback.error.invalid_scope": "要求されたスコープはOAuthプロバイダに拒否されました。",
  "oauth.callback.error.server_error": "OAuthプロバイダで内部エラーが発生しました。",
  "oauth.callback.error.temporarily_unavailable": "OAuthプロバイダは一時的に利用できません。",
  "oauth.callback.error.generic":
    "OAuthプロバイダがエラーを返しました。Omnesisアプリからもう一度お試しください。",
  "oauth.callback.missingState":
    "サインインを始めずにこのページが開かれました。Omnesisからサインインを始めてください。",
  "oauth.callback.missingCode":
    "サインインが完了しないままプロバイダーから戻されました。Omnesisからやり直してください。",
  "oauth.callback.flowNotFound":
    "このサインインは終了したか、期限が切れています。Omnesisからやり直してください。",
  "oauth.callback.answeredOnCollector":
    "このサインインは、ここではなくcollectorを実行しているマシンで応答されます。",
  "oauth.callback.alreadyUsed": "このサインインはすでに受け付け済みです。",
  "oauth.callback.success": "Omnesisがサインインを完了しています。",
  "oauth.callback.deliveryFailed":
    "ソースを実行しているコンピューターにサインインを渡せませんでした。Omnesisからもう一度お試しください。",
  "oauth.consent.eyebrow": "Omnesisへのアクセス要求",
  "oauth.consent.title": "{clientName}を認可",
  "oauth.consent.heading": "{clientName}が接続を求めています",
  "oauth.consent.intro":
    "{clientNameBold}はクライアントが申告した名前です。承認する前に下の送信先を確認してください。この一時的な認可ページは、デバイスとしてペアリングされていません。",
  "oauth.consent.factResource": "MCPリソース",
  "oauth.consent.factRedirects": "リダイレクト先",
  "oauth.consent.scanPrompt": "iPhoneかAndroidのOmnesisでスキャン",
  "oauth.consent.qrAria": "Omnesisモバイルアプリでスキャンして認可",
  "oauth.consent.qrFallback": "Omnesisを開き、下に表示された認可コードを入力してください。",
  "oauth.consent.qrUnavailable": "QRを表示できません。代わりにコードを入力してください。",
  "oauth.consent.codePrompt":
    "または、ログイン済みのOmnesisポータルかモバイルアプリを開いて、このコードを入力してください:",
  "oauth.consent.copyCodeAria": "認可コードをコピー",
  "oauth.consent.stepsHint":
    "その後Omnesisが3つのステップを案内します。このクライアントに許可する操作、データとプライバシーを選び、確認して許可します。",
  "oauth.consent.expiresStatus":
    "このリクエストは{expiresAt}に期限切れになります。{link}から承認できます。",
  "oauth.consent.connectLinkText": "ポータルの「設定」→「アクセス」→「エージェントを接続」",
  "oauth.consent.state.approved.title": "承認済み",
  "oauth.consent.state.approved.detail": "{clientName}は接続を完了できます。",
  "oauth.consent.state.denied.title": "拒否しました",
  "oauth.consent.state.denied.detail": "何も共有されていません。",
  "oauth.consent.state.expired.title": "期限切れ",
  "oauth.consent.state.expired.detail": "この認可リクエストは期限切れです。",
  "oauth.consent.state.done.title": "完了",
  "oauth.consent.state.done.detail": "このページは閉じてかまいません。",
  "oauth.consent.gone.title": "認可リクエストを利用できません",
  "oauth.consent.gone.heading": "このリクエストはもう利用できません",
  "oauth.consent.gone.p1":
    "認可リクエストの有効時間は10分で、判断できるのは1回だけです。このリクエストは期限切れか、すでに承認または拒否されているため、リンクとコードは使えません。",
  "oauth.consent.gone.p2":
    "このクライアントを接続するには、クライアント側からもう一度接続を開始してください。新しいコードが表示されるので、スマートフォンのOmnesisか{link}で承認してください。",
  "oauth.consent.finished.title": "接続完了",
  "oauth.consent.finished.heading": "クライアントはすでに接続を完了しています",
  "oauth.consent.finished.body": "このウィンドウは閉じてかまいません。",
  "startup.docTitle": "起動中 · Omnesis",
  "startup.titleStarting": "gatewayを起動しています",
  "startup.subtitleStarting": "準備ができるとページが自動で開きます。",
  "startup.titleFailed": "gatewayを起動できませんでした",
  "startup.subtitleFailed": "詳しくはgatewayのサービスログを確認してください。",
  "startup.phaseFailed": "起動に問題があります",
  "startup.summaryFailed": "gatewayが再起動すると、このページは再接続します。",
  "startup.titleStopping": "gatewayを停止しています",
  "startup.subtitleStopping": "サービスを安全に終了しています。",
  "startup.phaseStopping": "サービスを停止中",
  "startup.summaryStopping": "gatewayが戻るのを待っています。",
  "startup.phaseReady": "準備完了",
  "startup.summaryReady": "ページを開いています…",
  "startup.cardAria": "gatewayの起動の進行状況",
  "startup.phaseInitial": "起動の進行状況",
  "startup.stepsAria": "起動のステップ",
  "startup.summaryConnecting": "gatewayに接続中…",
  "startup.noscript":
    "起動の進行状況を表示するにはJavaScriptを有効にし、再読み込みしてページを開いてください。",
  "startup.state.pending": "待機中",
  "startup.state.running": "実行中",
  "startup.state.succeeded": "完了",
  "startup.state.skipped": "不要",
  "startup.state.failed": "失敗",
  "startup.state.blocked": "ブロック",
  "startup.state.upNext": "次の処理",
  "startup.elapsed": "経過時間 {duration}",
  "startup.stepsComplete": "{total}ステップ中{completed}完了",
  "startup.stepsParallel": "{count}ステップを並行して実行中。",
  "startup.migrationsCommitted": "移行{total}件中{completed}件を確定",
  "startup.applyingMigration": " · 移行{current}を適用中",
  "startup.reconnectingPhase": "gatewayに再接続中",
  "startup.reconnectingWithSnapshot":
    "最後に確認できた起動状態を表示しています。新しい情報を待っています…",
  "startup.reconnectingWithoutSnapshot":
    "gatewayの起動の進行状況を待っています。このページは自動で再接続します。",
  "push.deviceFallback": "デバイス",
  "push.kind.ios": "iOSデバイス",
  "push.kind.android": "Androidデバイス",
  "push.kind.collector": "collector",
  "push.kind.cli": "コマンドラインクライアント",
  "push.kind.portal": "ブラウザ",
  "push.pairing.joinedTitle": "新しいデバイスが接続しました",
  "push.pairing.joinedBody":
    "{device}がgatewayに接続しました。心当たりがない場合はタップして削除してください。",
  "push.pairing.requestTitle": "これはあなたですか？",
  "push.pairing.requestBody":
    "{device}がgatewayへの接続を求めています。タップして確認してください。",
  "push.certIncident.title": "セキュリティの確認が必要",
  "push.certIncident.body":
    "Omnesisは、要求していないgatewayの証明書を検出しました。新しいデバイスは承認待ちになります。詳しくはgatewayでomnesis cloud statusを実行してください。",
  "push.needsAuth.title": "再認証が必要",
  "push.needsAuth.body":
    "{principal}の同期を続けるには、{deviceName}で再度サインインしてください。",
  "push.sourcePerm.fallbackSource": "モバイルのソース",
  "push.sourcePerm.fallbackDevice": "該当するデバイス",
  "push.sourcePerm.fallbackLabel": "権限アクセス",
  "push.sourcePerm.fallbackImpact": "データ収集に支障があります。",
  "push.sourcePerm.fallbackRemediation": "Omnesisを開いてアクセスを修復してください。",
  "push.sourcePerm.staleTitle": "ソースの確認が滞っています",
  "push.sourcePerm.staleBody":
    "データを提供するどのデバイスからも、最近の{sourceName}の権限確認が届いていません。{deviceName}か別の提供デバイスでOmnesisを開き、バックグラウンドアクセスを確認してください。このソースを提供しなくなったデバイスは、ペアリング済みデバイスから削除してください。",
  "push.sourcePerm.title": "ソースの権限の確認が必要",
  "push.sourcePerm.body": "{deviceName}の{sourceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "ソースからの受信が止まっています",
  "push.sourceStopped.body":
    "{deviceName}の{sources}から、通常より長い間データが届いていません。新しいデータが欠けている可能性があります。",
  "push.sourceStopped.holdingBody":
    "{deviceName}の{sources}から、通常より長い間データが届いていません。待機中: {watches}。",
  "push.quietDevice.title": "{deviceName}はまだ使っていますか？",
  "push.quietDevice.body":
    "2週間データが送られておらず、Omnesisはまだ待っています。その端末でOmnesisを開いて同期するか、「ソース」で待機をやめてください。",
  "push.quietDevice.holdingBody":
    "2週間データが送られておらず、Omnesisはまだ待っています。待機中: {watches}。その端末でOmnesisを開いて同期するか、「ソース」で待機をやめてください。",
  "push.privacy.title": "プライバシーレビューが必要",
  "push.privacy.body": "Omnesisを開いて回答を確認してください。",
  "push.tailscale.waitingTitle": "参加待ちのデバイス",
  "push.tailscale.waitingWhere": "（{machine}上）",
  "push.tailscale.waitingBody":
    "{name}{where}がTailscale経由の参加を求めています。タップして確認してください。",
  "push.tailscale.joinedTitle": "新しいデバイスが参加しました",
  "push.tailscale.joinedBody":
    "{name}がTailscale経由でgatewayに参加しました。心当たりがない場合は「デバイス」で削除してください。",
};
