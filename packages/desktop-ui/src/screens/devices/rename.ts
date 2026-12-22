// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";

const MAX_NAME = 64;

/** The name as the library accepts it, or nothing. */
export function deviceNameOf(draft: string): string | undefined {
  const name = draft.trim();
  return name.length > 0 && name.length <= MAX_NAME && !/\p{Cc}/u.test(name) ? name : undefined;
}

export class RenameDeviceScreen extends Screen {
  readonly #app: App;
  readonly #device: DeviceRow;
  #draft: string;
  #failure: string | undefined;
  #saving = false;

  constructor(app: App, device: DeviceRow) {
    super();
    this.#app = app;
    this.#device = device;
    this.#draft = device.name;
  }

  render(): UiNode {
    const { nav } = this.#app;
    const save = (): void => void this.#save();
    return ui.dialog(
      {
        name: "device-rename",
        title: `Rename ${this.#device.name}`,
        size: "small",
        onClose: () => nav.leave(this),
        actions: [
          ui.button({
            name: "device-rename-cancel",
            title: "Cancel",
            onActivate: () => nav.leave(this),
          }),
          ui.button({
            name: "device-rename-save",
            title: "Rename",
            style: "suggested",
            isDefault: true,
            busy: this.#saving,
            disabled: this.#saving || deviceNameOf(this.#draft) === undefined,
            onActivate: save,
          }),
        ],
      },
      ui.textRow({
        name: "device-rename-name",
        label: "Name",
        value: this.#draft,
        help: `Use a unique name up to ${MAX_NAME} characters. Some symbols count twice.`,
        error: this.#failure,
        focus: true,
        disabled: this.#saving,
        onChange: (value) => {
          this.#draft = value;
          this.#failure = undefined;
          this.changed();
        },
        onSubmit: save,
      }),
    );
  }

  async #save(): Promise<void> {
    const name = deviceNameOf(this.#draft);
    if (this.#saving || name === undefined) return;
    const { library, nav } = this.#app;
    this.#saving = true;
    this.#failure = undefined;
    this.changed();
    try {
      await library.api.send("PATCH", `/admin/devices/${pathPart(this.#device.id)}`, {
        body: { name },
      });
      await library.refresh();
      nav.leave(this);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#saving = false;
      this.#failure = isRefusal(error, 409, "DEVICE_NAME_TAKEN")
        ? "Another device already has that name."
        : plainFailure(error, "This device could not be renamed. Try another name.");
      this.changed();
    }
  }
}
