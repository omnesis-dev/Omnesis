// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Whether the owner turned on "Image Understanding" in Omnesis Lab, as `/status` says on
// `lab.imageUnderstanding`. Everything the portal shows because of it reads this one answer: the
// pictures in front of documents, the picture matches of a search and the wider result cards.
// What the gateway leaves out of its answers while the feature is off needs no check of its own.

import { useEffect, useState } from "preact/hooks";

let current = null;
const listeners = new Set();

/** Record what `/status` said. */
export function setImageUnderstanding(enabled) {
  if (enabled === current) return;
  current = enabled;
  for (const listener of listeners) listener(current);
}

/** Record that `/status` could not be read: off, unless an earlier read said otherwise. */
export function imageUnderstandingUnreadable() {
  if (current === null) setImageUnderstanding(false);
}

/** `true` or `false`, or null until `/status` answered; re-renders the component when it changes. */
export function useImageUnderstanding() {
  const [enabled, setEnabled] = useState(current);
  useEffect(() => {
    listeners.add(setEnabled);
    setEnabled(current);
    return () => listeners.delete(setEnabled);
  }, []);
  return enabled;
}

/** Forget what was read, for tests. */
export function resetImageUnderstanding() {
  setImageUnderstanding(null);
}
