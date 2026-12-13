// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { setRouteLeaveGuard } from "../../lib/router.js";
import { t } from "../../lib/i18n.js";

export function useLevelExitGuard(dirty, busy, onClose, inFlight) {
  const active = useRef(dirty);
  const pending = useRef(busy);
  pending.current = busy;
  const blocked = () => pending.current || inFlight?.current === true;
  const cleared = useRef(false);
  const [confirm, setConfirm] = useState(false);
  const opener = useRef(null);
  const keepEditing = () => {
    if (blocked()) return;
    setConfirm(false);
    opener.current?.focus?.();
  };
  active.current = dirty && !cleared.current;
  // Installed when the page commits, not after it paints, so a history step
  // taken right after a route change asks this page and not the one it replaced.
  useLayoutEffect(() => {
    setRouteLeaveGuard(() =>
      blocked() ? false : active.current ? t("access.flow.exit.leavePrompt") : null,
    );
    const warn = (event) => {
      if (active.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      setRouteLeaveGuard(null);
      window.removeEventListener("beforeunload", warn);
    };
  }, []);
  const leave = () => {
    if (blocked() || cleared.current) return;
    cleared.current = true;
    active.current = false;
    setRouteLeaveGuard(null);
    onClose();
  };
  return {
    close: () => {
      if (blocked()) return;
      if (dirty) {
        opener.current = document.activeElement;
        setConfirm(true);
      }
      else leave();
    },
    saved: () => {
      cleared.current = true;
      active.current = false;
      setRouteLeaveGuard(null);
    },
    confirmation: html`<div class="guided-exit-confirmation">
      <${ConfirmModal}
        open=${confirm}
        title=${t("access.flow.exit.title")}
        body=${t("access.flow.exit.body")}
        confirmLabel=${t("access.flow.exit.confirm")}
        cancelLabel=${t("access.flow.exit.cancel")}
        confirmDisabled=${busy}
        cancelDisabled=${busy}
        onCancel=${keepEditing}
        onConfirm=${leave}
      />
    </div>`,
  };
}
