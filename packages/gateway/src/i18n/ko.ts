// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const ko: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "로그인을 받았습니다",
  "oauth.callback.headingCancelled": "로그인을 취소했습니다",
  "oauth.callback.headingError": "로그인이 완료되지 않았습니다",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "이 페이지를 닫고 Omnesis로 돌아가도 됩니다.",
  "oauth.callback.error.access_denied": "아무것도 연결되지 않았습니다.",
  "oauth.callback.error.invalid_request": "OAuth 제공업체가 잘못된 형식의 요청이라며 거부했습니다.",
  "oauth.callback.error.invalid_client": "OAuth 클라이언트 자격 증명이 잘못 구성되었습니다.",
  "oauth.callback.error.invalid_grant": "인증 부여가 거부되었습니다.",
  "oauth.callback.error.unauthorized_client": "OAuth 클라이언트에 이 부여 유형 권한이 없습니다.",
  "oauth.callback.error.unsupported_response_type":
    "OAuth 제공업체가 요청한 응답 유형을 지원하지 않습니다.",
  "oauth.callback.error.invalid_scope": "OAuth 제공업체가 요청한 범위를 거부했습니다.",
  "oauth.callback.error.server_error": "OAuth 제공업체가 내부 오류를 반환했습니다.",
  "oauth.callback.error.temporarily_unavailable": "OAuth 제공업체를 일시적으로 사용할 수 없습니다.",
  "oauth.callback.error.generic":
    "OAuth 제공업체가 오류를 반환했습니다. Omnesis 앱에서 다시 시도하세요.",
  "oauth.callback.missingState":
    "로그인을 시작하지 않은 채 이 페이지가 열렸습니다. Omnesis에서 로그인을 시작하세요.",
  "oauth.callback.missingCode":
    "제공업체가 로그인을 마치지 않고 돌려보냈습니다. Omnesis에서 다시 시작하세요.",
  "oauth.callback.flowNotFound":
    "이 로그인은 끝났거나 만료되었습니다. Omnesis에서 다시 시작하세요.",
  "oauth.callback.answeredOnCollector":
    "이 로그인은 여기가 아니라 collector를 실행 중인 컴퓨터에서 처리합니다.",
  "oauth.callback.alreadyUsed": "이 로그인은 이미 받았습니다.",
  "oauth.callback.success": "Omnesis가 로그인을 마무리하고 있습니다.",
  "oauth.callback.deliveryFailed":
    "소스를 실행하는 컴퓨터에 로그인을 전달하지 못했습니다. Omnesis에서 다시 시도하세요.",
  "oauth.consent.eyebrow": "Omnesis 접근 요청",
  "oauth.consent.title": "{clientName} 승인",
  "oauth.consent.heading": "{clientName}에서 연결을 요청합니다",
  "oauth.consent.intro":
    "{clientNameBold}은(는) 클라이언트가 스스로 알린 이름입니다. 승인하기 전에 아래 대상을 확인하세요. 이 임시 승인 페이지는 기기로 페어링되지 않습니다.",
  "oauth.consent.factResource": "MCP 리소스",
  "oauth.consent.factRedirects": "리디렉션 대상",
  "oauth.consent.scanPrompt": "iPhone 또는 Android의 Omnesis로 스캔하세요",
  "oauth.consent.qrAria": "Omnesis 모바일 앱에서 스캔하여 승인",
  "oauth.consent.qrFallback": "Omnesis를 열고 아래에 표시된 승인 코드를 입력하세요.",
  "oauth.consent.qrUnavailable": "QR을 사용할 수 없습니다. 대신 코드를 입력하세요.",
  "oauth.consent.codePrompt":
    "또는 로그인한 Omnesis 포털이나 모바일 앱을 열고 이 코드를 입력하세요:",
  "oauth.consent.copyCodeAria": "승인 코드 복사",
  "oauth.consent.stepsHint":
    "이후 Omnesis가 세 단계로 안내합니다: 클라이언트가 할 수 있는 작업 선택, 데이터 및 개인정보 선택, 검토 후 허용.",
  "oauth.consent.expiresStatus":
    "이 요청은 {expiresAt}에 만료됩니다. {link}에서 승인할 수 있습니다.",
  "oauth.consent.connectLinkText": "포털 설정 → 접근 권한 → 에이전트 연결",
  "oauth.consent.state.approved.title": "승인됨",
  "oauth.consent.state.approved.detail": "{clientName}에서 연결을 마칠 수 있습니다.",
  "oauth.consent.state.denied.title": "거부됨",
  "oauth.consent.state.denied.detail": "아무것도 공유되지 않았습니다.",
  "oauth.consent.state.expired.title": "만료됨",
  "oauth.consent.state.expired.detail": "이 승인 요청이 만료되었습니다.",
  "oauth.consent.state.done.title": "완료",
  "oauth.consent.state.done.detail": "이 페이지를 닫아도 됩니다.",
  "oauth.consent.gone.title": "승인 요청을 사용할 수 없음",
  "oauth.consent.gone.heading": "이 요청은 더 이상 사용할 수 없습니다",
  "oauth.consent.gone.p1":
    "승인 요청은 10분간 유효하며 한 번만 결정할 수 있습니다. 이 요청은 만료되었거나 이미 승인 또는 거부되었으므로 링크와 코드를 다시 사용할 수 없습니다.",
  "oauth.consent.gone.p2":
    "이 클라이언트를 연결하려면 클라이언트에서 연결을 다시 시작하세요. 새 코드가 표시되면 휴대전화의 Omnesis 또는 {link}에서 승인하세요.",
  "oauth.consent.finished.title": "연결 완료",
  "oauth.consent.finished.heading": "클라이언트가 이미 연결을 마쳤습니다",
  "oauth.consent.finished.body": "이 창을 닫아도 됩니다.",
  "startup.docTitle": "시작 중 · Omnesis",
  "startup.titleStarting": "gateway를 시작하는 중입니다",
  "startup.subtitleStarting": "준비되면 페이지가 자동으로 열립니다.",
  "startup.titleFailed": "gateway를 시작할 수 없습니다",
  "startup.subtitleFailed": "자세한 내용은 gateway 서비스 로그를 확인하세요.",
  "startup.phaseFailed": "시작에 확인이 필요합니다",
  "startup.summaryFailed": "gateway가 다시 시작되면 이 페이지가 다시 연결됩니다.",
  "startup.titleStopping": "gateway를 중지하는 중입니다",
  "startup.subtitleStopping": "서비스를 안전하게 종료하는 중입니다.",
  "startup.phaseStopping": "서비스 중지 중",
  "startup.summaryStopping": "gateway가 다시 돌아오기를 기다리는 중입니다.",
  "startup.phaseReady": "준비됨",
  "startup.summaryReady": "페이지를 여는 중…",
  "startup.cardAria": "Gateway 시작 진행 상황",
  "startup.phaseInitial": "시작 진행 상황",
  "startup.stepsAria": "시작 단계",
  "startup.summaryConnecting": "gateway에 연결하는 중…",
  "startup.noscript":
    "실시간 시작 진행 상황을 보려면 JavaScript를 켠 후 새로고침하여 페이지를 여세요.",
  "startup.state.pending": "대기",
  "startup.state.running": "진행 중",
  "startup.state.succeeded": "완료",
  "startup.state.skipped": "필요 없음",
  "startup.state.failed": "실패",
  "startup.state.blocked": "차단됨",
  "startup.state.upNext": "다음 차례",
  "startup.elapsed": "{duration} 경과",
  "startup.stepsComplete": "{total}단계 중 {completed}단계 완료",
  "startup.stepsParallel": "{count}개 단계가 병렬로 실행 중입니다.",
  "startup.migrationsCommitted": "마이그레이션 {total}개 중 {completed}개 커밋됨",
  "startup.applyingMigration": " · 마이그레이션 {current} 적용 중",
  "startup.reconnectingPhase": "gateway에 다시 연결하는 중",
  "startup.reconnectingWithSnapshot":
    "마지막으로 확인한 시작 상태를 표시합니다. 새 업데이트를 기다리는 중…",
  "startup.reconnectingWithoutSnapshot":
    "gateway의 시작 진행 상황을 기다리는 중입니다. 이 페이지는 자동으로 다시 연결됩니다.",
  "push.deviceFallback": "기기",
  "push.kind.ios": "iOS 기기",
  "push.kind.android": "Android 기기",
  "push.kind.collector": "collector",
  "push.kind.cli": "명령줄 클라이언트",
  "push.kind.portal": "브라우저",
  "push.pairing.joinedTitle": "새 기기 연결됨",
  "push.pairing.joinedBody":
    "{device}이(가) gateway에 연결되었습니다. 본인이 아닌가요? 눌러서 제거하세요.",
  "push.pairing.requestTitle": "본인이 맞나요?",
  "push.pairing.requestBody": "{device}이(가) gateway에 연결하려고 합니다. 눌러서 검토하세요.",
  "push.certIncident.title": "보안 확인 필요",
  "push.certIncident.body":
    "Omnesis가 요청하지 않은 gateway 인증서를 발견했습니다. 새 기기는 이제 승인을 기다립니다. 자세한 내용은 gateway에서 omnesis cloud status를 실행하세요.",
  "push.needsAuth.title": "재인증 필요",
  "push.needsAuth.body": "{principal} 동기화를 유지하려면 {deviceName}에서 다시 로그인하세요.",
  "push.sourcePerm.fallbackSource": "모바일 소스",
  "push.sourcePerm.fallbackDevice": "해당 기기",
  "push.sourcePerm.fallbackLabel": "권한 접근",
  "push.sourcePerm.fallbackImpact": "데이터 수집이 저하되었습니다.",
  "push.sourcePerm.fallbackRemediation": "Omnesis를 열어 접근 권한을 복구하세요.",
  "push.sourcePerm.staleTitle": "소스 확인 지연",
  "push.sourcePerm.staleBody":
    "최근 어떤 참여 기기에서도 {sourceName} 권한 확인이 도착하지 않았습니다. {deviceName} 또는 다른 참여 기기에서 Omnesis를 열어 백그라운드 접근을 확인하세요. 더 이상 이 소스에 참여하지 않는 기기는 페어링된 기기에서 제거하세요.",
  "push.sourcePerm.title": "소스 권한 확인 필요",
  "push.sourcePerm.body": "{deviceName}의 {sourceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "소스에서 데이터가 오지 않습니다",
  "push.sourceStopped.body":
    "{deviceName}의 {sources}을(를) 평소보다 오랫동안 모두 확인하지 못했습니다. 최근 데이터가 빠져 있을 수 있습니다.",
  "push.sourceStopped.holdingBody":
    "{deviceName}의 {sources}을(를) 평소보다 오랫동안 모두 확인하지 못했습니다. 대기 중: {watches}.",
  "push.quietDevice.title": "{deviceName}을(를) 아직 사용하시나요?",
  "push.quietDevice.body":
    "2주 동안 아무것도 보내지 않았으며 Omnesis가 계속 기다리고 있습니다. 해당 기기에서 Omnesis를 열어 동기화하거나 소스에서 대기를 중단하세요.",
  "push.quietDevice.holdingBody":
    "2주 동안 아무것도 보내지 않았으며 Omnesis가 계속 기다리고 있습니다. 대기 중: {watches}. 해당 기기에서 Omnesis를 열어 동기화하거나 소스에서 대기를 중단하세요.",
  "push.privacy.title": "개인정보 검토 필요",
  "push.privacy.body": "Omnesis를 열어 응답을 검토하세요.",
  "push.tailscale.waitingTitle": "참여 대기 중인 기기",
  "push.tailscale.waitingWhere": " ({machine})",
  "push.tailscale.waitingBody":
    "{name}{where}이(가) Tailscale을 통해 참여하려고 합니다. 눌러서 검토하세요.",
  "push.tailscale.joinedTitle": "새 기기 참여",
  "push.tailscale.joinedBody":
    "{name}이(가) Tailscale을 통해 gateway에 참여했습니다. 본인이 아닌가요? 기기에서 제거하세요.",
};
