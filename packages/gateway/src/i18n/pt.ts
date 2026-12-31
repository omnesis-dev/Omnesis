// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const pt: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "Login recebido",
  "oauth.callback.headingCancelled": "Login cancelado",
  "oauth.callback.headingError": "O login não foi concluído",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Você pode fechar esta página e voltar ao Omnesis.",
  "oauth.callback.error.access_denied": "Nada foi conectado.",
  "oauth.callback.error.invalid_request":
    "O provedor OAuth rejeitou a solicitação por estar malformada.",
  "oauth.callback.error.invalid_client":
    "As credenciais do cliente OAuth estão configuradas incorretamente.",
  "oauth.callback.error.invalid_grant": "A concessão de autorização foi rejeitada.",
  "oauth.callback.error.unauthorized_client":
    "O cliente OAuth não está autorizado a usar este tipo de concessão.",
  "oauth.callback.error.unsupported_response_type":
    "O provedor OAuth não oferece o tipo de resposta solicitado.",
  "oauth.callback.error.invalid_scope":
    "Os escopos solicitados foram rejeitados pelo provedor OAuth.",
  "oauth.callback.error.server_error": "O provedor OAuth retornou um erro interno.",
  "oauth.callback.error.temporarily_unavailable":
    "O provedor OAuth está temporariamente indisponível.",
  "oauth.callback.error.generic":
    "O provedor OAuth retornou um erro. Tente de novo pelo app Omnesis.",
  "oauth.callback.missingState":
    "Esta página foi aberta sem um login em andamento. Comece o login pelo Omnesis.",
  "oauth.callback.missingCode":
    "O provedor devolveu você sem concluir o login. Comece de novo pelo Omnesis.",
  "oauth.callback.flowNotFound": "Este login terminou ou expirou. Comece de novo pelo Omnesis.",
  "oauth.callback.answeredOnCollector":
    "Este login é respondido na máquina que executa o collector, não aqui.",
  "oauth.callback.alreadyUsed": "Este login já foi recebido.",
  "oauth.callback.success": "O Omnesis está concluindo o login.",
  "oauth.callback.deliveryFailed":
    "O Omnesis não conseguiu passar este login ao computador que executa a fonte. Tente de novo pelo Omnesis.",
  "oauth.consent.eyebrow": "Pedido de acesso ao Omnesis",
  "oauth.consent.title": "Autorizar {clientName}",
  "oauth.consent.heading": "{clientName} quer se conectar",
  "oauth.consent.intro":
    "{clientNameBold} é um nome informado pelo cliente. Confira os destinos abaixo antes de aprovar. Esta página temporária de autorização não é pareada como dispositivo.",
  "oauth.consent.factResource": "Recurso MCP",
  "oauth.consent.factRedirects": "Redireciona para",
  "oauth.consent.scanPrompt": "Escaneie com o Omnesis no iPhone ou Android",
  "oauth.consent.qrAria": "Escaneie para autorizar no app móvel do Omnesis",
  "oauth.consent.qrFallback": "Abra o Omnesis e digite o código de autorização mostrado abaixo.",
  "oauth.consent.qrUnavailable": "QR indisponível. Digite o código.",
  "oauth.consent.codePrompt":
    "Ou abra um Portal ou app móvel do Omnesis autenticado e digite este código:",
  "oauth.consent.copyCodeAria": "Copiar código de autorização",
  "oauth.consent.stepsHint":
    "O Omnesis então guia você em três etapas: escolher o que este cliente pode fazer, escolher dados e privacidade e, por fim, revisar e permitir.",
  "oauth.consent.expiresStatus":
    "Este pedido expira em {expiresAt}. Você pode aprová-lo em {link}.",
  "oauth.consent.connectLinkText": "Portal Configurações → Acesso → Conectar um agente",
  "oauth.consent.state.approved.title": "Aprovado",
  "oauth.consent.state.approved.detail": "{clientName} pode concluir a conexão.",
  "oauth.consent.state.denied.title": "Recusado",
  "oauth.consent.state.denied.detail": "Nada foi compartilhado.",
  "oauth.consent.state.expired.title": "Expirado",
  "oauth.consent.state.expired.detail": "Este pedido de autorização expirou.",
  "oauth.consent.state.done.title": "Concluído",
  "oauth.consent.state.done.detail": "Você pode fechar esta página.",
  "oauth.consent.gone.title": "Pedido de autorização indisponível",
  "oauth.consent.gone.heading": "Este pedido não está mais disponível",
  "oauth.consent.gone.p1":
    "Pedidos de autorização duram dez minutos e cada um é decidido uma única vez. Este expirou ou já foi aprovado ou recusado, então o link e o código não funcionarão de novo.",
  "oauth.consent.gone.p2":
    "Para conectar este cliente, inicie a conexão de novo no próprio cliente — ele mostrará um código novo — e aprove-o no Omnesis do seu telefone ou em {link}.",
  "oauth.consent.finished.title": "Conexão concluída",
  "oauth.consent.finished.heading": "O cliente já terminou de se conectar",
  "oauth.consent.finished.body": "Você pode fechar esta janela.",
  "startup.docTitle": "Iniciando · Omnesis",
  "startup.titleStarting": "Seu gateway está iniciando",
  "startup.subtitleStarting": "Sua página abrirá automaticamente quando estiver pronto.",
  "startup.titleFailed": "Seu gateway não conseguiu iniciar",
  "startup.subtitleFailed": "Veja os logs do serviço do gateway para detalhes.",
  "startup.phaseFailed": "A inicialização requer atenção",
  "startup.summaryFailed": "Esta página reconectará se o gateway reiniciar.",
  "startup.titleStopping": "Seu gateway está parando",
  "startup.subtitleStopping": "Encerrando os serviços com segurança.",
  "startup.phaseStopping": "Parando serviços",
  "startup.summaryStopping": "Aguardando o gateway voltar.",
  "startup.phaseReady": "Pronto",
  "startup.summaryReady": "Abrindo sua página…",
  "startup.cardAria": "Progresso da inicialização do gateway",
  "startup.phaseInitial": "Progresso da inicialização",
  "startup.stepsAria": "Etapas da inicialização",
  "startup.summaryConnecting": "Conectando ao seu gateway…",
  "startup.noscript":
    "Ative o JavaScript para ver o progresso ao vivo e depois atualize para abrir sua página.",
  "startup.state.pending": "Aguardando",
  "startup.state.running": "Em andamento",
  "startup.state.succeeded": "Concluído",
  "startup.state.skipped": "Desnecessário",
  "startup.state.failed": "Falhou",
  "startup.state.blocked": "Bloqueado",
  "startup.state.upNext": "A seguir",
  "startup.elapsed": "{duration} decorridos",
  "startup.stepsComplete": "{completed} de {total} etapas concluídas",
  "startup.stepsParallel": "{count} etapas estão rodando em paralelo.",
  "startup.migrationsCommitted": "{completed} de {total} migrações aplicadas",
  "startup.applyingMigration": " · aplicando migração {current}",
  "startup.reconnectingPhase": "Reconectando ao seu gateway",
  "startup.reconnectingWithSnapshot":
    "Mostrando o último estado de inicialização confirmado. Aguardando atualização…",
  "startup.reconnectingWithoutSnapshot":
    "Aguardando o progresso da inicialização do gateway. Esta página reconectará automaticamente.",
  "push.deviceFallback": "Um dispositivo",
  "push.kind.ios": "Um dispositivo iOS",
  "push.kind.android": "Um dispositivo Android",
  "push.kind.collector": "Um collector",
  "push.kind.cli": "Um cliente de linha de comando",
  "push.kind.portal": "Um navegador",
  "push.pairing.joinedTitle": "Novo dispositivo conectado",
  "push.pairing.joinedBody":
    "{device} se conectou ao seu gateway. Não foi você? Toque para removê-lo.",
  "push.pairing.requestTitle": "É você?",
  "push.pairing.requestBody": "{device} quer se conectar ao seu gateway. Toque para revisar.",
  "push.certIncident.title": "Verificação de segurança necessária",
  "push.certIncident.body":
    "O Omnesis encontrou um certificado para seu gateway que ele não solicitou. Novos dispositivos agora esperam sua aprovação. No gateway, execute omnesis cloud status para detalhes.",
  "push.needsAuth.title": "Login necessário",
  "push.needsAuth.body": "Entre de novo em {deviceName} para manter {principal} sincronizando.",
  "push.sourcePerm.fallbackSource": "Fonte móvel",
  "push.sourcePerm.fallbackDevice": "o dispositivo afetado",
  "push.sourcePerm.fallbackLabel": "Acesso de permissão",
  "push.sourcePerm.fallbackImpact": "A coleta de dados está prejudicada.",
  "push.sourcePerm.fallbackRemediation": "Abra o Omnesis para reparar o acesso.",
  "push.sourcePerm.staleTitle": "Verificação de fonte atrasada",
  "push.sourcePerm.staleBody":
    "Nenhuma verificação recente de permissão de {sourceName} chegou de um dispositivo colaborador. Abra o Omnesis em {deviceName} ou outro colaborador para confirmar o acesso em segundo plano. Se um dispositivo não colabora mais com esta fonte, remova-o em Dispositivos pareados.",
  "push.sourcePerm.title": "Permissão de fonte requer atenção",
  "push.sourcePerm.body": "{sourceName} em {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "Uma fonte parou de responder",
  "push.sourceStopped.body":
    "O Omnesis não consegue verificar tudo de {sources} em {deviceName} há mais tempo do que o normal. Dados recentes podem estar faltando.",
  "push.sourceStopped.holdingBody":
    "O Omnesis não consegue verificar tudo de {sources} em {deviceName} há mais tempo do que o normal. Aguardando: {watches}.",
  "push.quietDevice.title": "Você ainda usa {deviceName}?",
  "push.quietDevice.body":
    "Ele não envia nada há duas semanas e o Omnesis ainda espera por ele. Abra o Omnesis no dispositivo para atualizá-lo ou pare de esperar em Fontes.",
  "push.quietDevice.holdingBody":
    "Ele não envia nada há duas semanas e o Omnesis ainda espera por ele. Aguardando: {watches}. Abra o Omnesis no dispositivo para atualizá-lo ou pare de esperar em Fontes.",
  "push.privacy.title": "Revisão de privacidade necessária",
  "push.privacy.body": "Abra o Omnesis para revisar uma resposta.",
  "push.tailscale.waitingTitle": "Dispositivo aguardando para entrar",
  "push.tailscale.waitingWhere": " em {machine}",
  "push.tailscale.waitingBody": "{name}{where} quer entrar pelo Tailscale. Toque para revisar.",
  "push.tailscale.joinedTitle": "Novo dispositivo entrou",
  "push.tailscale.joinedBody":
    "{name} entrou no seu gateway pelo Tailscale. Não foi você? Remova-o em Dispositivos.",
};
