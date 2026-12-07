// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt } from "../i18n/index.js";
import type { NotificationPublisher } from "../push/broadcast.js";

const log = createLogger("gateway:privacy:push");

export class PrivacyApprovalNotifier {
  constructor(
    private readonly publisher: NotificationPublisher,
    private readonly locale: () => SupportedLocale = () => DEFAULT_LOCALE,
  ) {}

  async notify(approvalId: string): Promise<void> {
    const results = await this.publisher.publish({
      kind: "privacy-approval",
      title: gt(this.locale(), "push.privacy.title"),
      body: gt(this.locale(), "push.privacy.body"),
      data: { approvalId },
      collapseId: `privacy:${approvalId}`,
    });
    log.info(
      `privacy approval ${approvalId}: wake accepted by ${results.filter((result) => result.ok).length}/${results.length} device(s)`,
    );
  }
}
