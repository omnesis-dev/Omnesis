// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const ru: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "Вход получен",
  "oauth.callback.headingCancelled": "Вход отменён",
  "oauth.callback.headingError": "Вход не завершён",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Закройте эту страницу и вернитесь в Omnesis.",
  "oauth.callback.error.access_denied": "Ничего не подключено.",
  "oauth.callback.error.invalid_request":
    "Провайдер OAuth отклонил запрос как неправильно сформированный.",
  "oauth.callback.error.invalid_client": "Учётные данные клиента OAuth настроены неверно.",
  "oauth.callback.error.invalid_grant": "Разрешение на авторизацию отклонено.",
  "oauth.callback.error.unauthorized_client": "Клиент OAuth не имеет права на этот тип разрешения.",
  "oauth.callback.error.unsupported_response_type":
    "Провайдер OAuth не поддерживает запрошенный тип ответа.",
  "oauth.callback.error.invalid_scope": "Провайдер OAuth отклонил запрошенные области доступа.",
  "oauth.callback.error.server_error": "Провайдер OAuth вернул внутреннюю ошибку.",
  "oauth.callback.error.temporarily_unavailable": "Провайдер OAuth временно недоступен.",
  "oauth.callback.error.generic": "Провайдер OAuth вернул ошибку. Повторите из приложения Omnesis.",
  "oauth.callback.missingState": "Эта страница открыта без начатого входа. Начните вход в Omnesis.",
  "oauth.callback.missingCode":
    "Провайдер вернул вас, не завершив вход. Начните его заново в Omnesis.",
  "oauth.callback.flowNotFound": "Этот вход завершён или истёк. Начните его заново в Omnesis.",
  "oauth.callback.answeredOnCollector":
    "Этот вход завершается на машине, где работает collector, а не здесь.",
  "oauth.callback.alreadyUsed": "Этот вход уже получен.",
  "oauth.callback.success": "Omnesis завершает вход.",
  "oauth.callback.deliveryFailed":
    "Omnesis не удалось передать этот вход на компьютер, где работает источник. Повторите попытку в Omnesis.",
  "oauth.consent.eyebrow": "Запрос доступа к Omnesis",
  "oauth.consent.title": "Авторизация {clientName}",
  "oauth.consent.heading": "{clientName} хочет подключиться",
  "oauth.consent.intro":
    "Имя {clientNameBold} сообщил сам клиент. Перед одобрением проверьте адреса ниже. Эта временная страница авторизации не сопрягается как устройство.",
  "oauth.consent.factResource": "Ресурс MCP",
  "oauth.consent.factRedirects": "Перенаправляет на",
  "oauth.consent.scanPrompt": "Отсканируйте в Omnesis на iPhone или Android",
  "oauth.consent.qrAria": "Отсканируйте, чтобы авторизовать в мобильном приложении Omnesis",
  "oauth.consent.qrFallback": "Откройте Omnesis и введите код авторизации ниже.",
  "oauth.consent.qrUnavailable": "QR-код недоступен. Введите код вручную.",
  "oauth.consent.codePrompt":
    "Или откройте портал Omnesis либо мобильное приложение с выполненным входом и введите код:",
  "oauth.consent.copyCodeAria": "Копировать код авторизации",
  "oauth.consent.stepsHint":
    "Затем Omnesis проведёт вас через три шага: выберите, что может делать клиент, выберите его данные и конфиденциальность, проверьте и разрешите.",
  "oauth.consent.expiresStatus": "Запрос истекает в {expiresAt}. Одобрить его можно из {link}.",
  "oauth.consent.connectLinkText": "Портал: Настройки → Доступ → Подключить агента",
  "oauth.consent.state.approved.title": "Одобрено",
  "oauth.consent.state.approved.detail": "{clientName} может завершить подключение.",
  "oauth.consent.state.denied.title": "Отклонено",
  "oauth.consent.state.denied.detail": "Ничего не передано.",
  "oauth.consent.state.expired.title": "Истекло",
  "oauth.consent.state.expired.detail": "Срок этого запроса авторизации истёк.",
  "oauth.consent.state.done.title": "Готово",
  "oauth.consent.state.done.detail": "Эту страницу можно закрыть.",
  "oauth.consent.gone.title": "Запрос авторизации недоступен",
  "oauth.consent.gone.heading": "Этот запрос больше недоступен",
  "oauth.consent.gone.p1":
    "Запросы авторизации действуют десять минут, и решение по каждому принимается один раз. Этот либо истёк, либо уже одобрен или отклонён, поэтому ссылка и код больше не сработают.",
  "oauth.consent.gone.p2":
    "Чтобы подключить клиента, начните подключение заново из самого клиента — он покажет новый код — и одобрите его в Omnesis на телефоне или из {link}.",
  "oauth.consent.finished.title": "Подключение завершено",
  "oauth.consent.finished.heading": "Клиент уже завершил подключение",
  "oauth.consent.finished.body": "Это окно можно закрыть.",
  "startup.docTitle": "Запуск · Omnesis",
  "startup.titleStarting": "Ваш gateway запускается",
  "startup.subtitleStarting": "Страница откроется автоматически, когда всё будет готово.",
  "startup.titleFailed": "Не удалось запустить gateway",
  "startup.subtitleFailed": "Подробности — в журналах службы gateway.",
  "startup.phaseFailed": "Запуск требует внимания",
  "startup.summaryFailed": "Страница переподключится, если gateway перезапустится.",
  "startup.titleStopping": "Ваш gateway останавливается",
  "startup.subtitleStopping": "Службы корректно завершаются.",
  "startup.phaseStopping": "Остановка служб",
  "startup.summaryStopping": "Ждём возвращения gateway.",
  "startup.phaseReady": "Готово",
  "startup.summaryReady": "Открываем страницу…",
  "startup.cardAria": "Ход запуска gateway",
  "startup.phaseInitial": "Ход запуска",
  "startup.stepsAria": "Этапы запуска",
  "startup.summaryConnecting": "Подключение к gateway…",
  "startup.noscript": "Включите JavaScript, чтобы видеть ход запуска, затем обновите страницу.",
  "startup.state.pending": "Ожидает",
  "startup.state.running": "Выполняется",
  "startup.state.succeeded": "Готово",
  "startup.state.skipped": "Не требуется",
  "startup.state.failed": "Сбой",
  "startup.state.blocked": "Заблокировано",
  "startup.state.upNext": "Следующий",
  "startup.elapsed": "Прошло {duration}",
  "startup.stepsComplete": "Выполнено этапов: {completed} из {total}",
  "startup.stepsParallel": "Этапов выполняется параллельно: {count}.",
  "startup.migrationsCommitted": "Применено миграций: {completed} из {total}",
  "startup.applyingMigration": " · применяется миграция {current}",
  "startup.reconnectingPhase": "Переподключение к gateway",
  "startup.reconnectingWithSnapshot":
    "Показано последнее подтверждённое состояние запуска. Ждём свежих данных…",
  "startup.reconnectingWithoutSnapshot":
    "Ждём данных о запуске gateway. Страница переподключится автоматически.",
  "push.deviceFallback": "Устройство",
  "push.kind.ios": "Устройство iOS",
  "push.kind.android": "Устройство Android",
  "push.kind.collector": "Collector",
  "push.kind.cli": "Клиент командной строки",
  "push.kind.portal": "Браузер",
  "push.pairing.joinedTitle": "Подключено новое устройство",
  "push.pairing.joinedBody":
    "К вашему gateway подключено: {device}. Это не вы? Нажмите, чтобы удалить.",
  "push.pairing.requestTitle": "Это вы?",
  "push.pairing.requestBody":
    "Запрос на подключение к gateway: {device}. Нажмите, чтобы проверить.",
  "push.certIncident.title": "Нужна проверка безопасности",
  "push.certIncident.body":
    "Omnesis обнаружил сертификат вашего gateway, который gateway не запрашивал. Новые устройства теперь ждут вашего одобрения. Подробности — команда omnesis cloud status на gateway.",
  "push.needsAuth.title": "Нужен повторный вход",
  "push.needsAuth.body":
    "Войдите снова на {deviceName}, чтобы синхронизация {principal} продолжалась.",
  "push.sourcePerm.fallbackSource": "Мобильный источник",
  "push.sourcePerm.fallbackDevice": "затронутом устройстве",
  "push.sourcePerm.fallbackLabel": "Разрешение доступа",
  "push.sourcePerm.fallbackImpact": "Сбор данных ограничен.",
  "push.sourcePerm.fallbackRemediation": "Откройте Omnesis, чтобы восстановить доступ.",
  "push.sourcePerm.staleTitle": "Давно не было проверки источника",
  "push.sourcePerm.staleBody":
    "Ни одно участвующее устройство давно не присылало проверку разрешений для {sourceName}. Откройте Omnesis на {deviceName} или другом участвующем устройстве, чтобы проверить фоновый доступ. Если устройство больше не участвует в этом источнике, удалите его из сопряжённых устройств.",
  "push.sourcePerm.title": "Проверьте разрешение источника",
  "push.sourcePerm.body": "{sourceName} на {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "Источник перестал отвечать",
  "push.sourceStopped.body":
    "Omnesis дольше обычного не удаётся полностью проверить {sources} на {deviceName}. Свежих данных может не хватать.",
  "push.sourceStopped.holdingBody":
    "Omnesis дольше обычного не удаётся полностью проверить {sources} на {deviceName}. Ждут данных: {watches}.",
  "push.quietDevice.title": "{deviceName} ещё используется?",
  "push.quietDevice.body":
    "Устройство две недели ничего не отправляло, и Omnesis всё ещё его ждёт. Откройте на нём Omnesis, чтобы данные обновились, или перестаньте ждать его в разделе «Источники».",
  "push.quietDevice.holdingBody":
    "Устройство две недели ничего не отправляло, и Omnesis всё ещё его ждёт. Ждут данных: {watches}. Откройте на нём Omnesis, чтобы данные обновились, или перестаньте ждать его в разделе «Источники».",
  "push.privacy.title": "Нужна проверка конфиденциальности",
  "push.privacy.body": "Откройте Omnesis, чтобы проверить ответ.",
  "push.tailscale.waitingTitle": "Устройство ждёт подключения",
  "push.tailscale.waitingWhere": " на {machine}",
  "push.tailscale.waitingBody":
    "Запрос на подключение через Tailscale: {name}{where}. Нажмите, чтобы проверить.",
  "push.tailscale.joinedTitle": "Новое устройство подключено",
  "push.tailscale.joinedBody":
    "К вашему gateway через Tailscale подключено: {name}. Это не вы? Удалите в разделе «Устройства».",
};
