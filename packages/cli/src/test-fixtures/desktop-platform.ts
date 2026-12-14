// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Hosts whose suites exercise the native desktop runtime and its packaging.
 *
 * The runtime runs only inside the macOS application. Its private state rests
 * on POSIX owner and mode bits, `O_NOFOLLOW` opens and Unix sockets, and it
 * refuses a folder or record whose ownership it cannot prove, which on Windows
 * is every one. macOS is the product platform; Linux runs the same POSIX
 * contract in CI. A suite gated on `desktopRuntimeHost` is reported as skipped
 * anywhere else, never silently passed.
 */
export const DESKTOP_RUNTIME_PLATFORMS: readonly NodeJS.Platform[] = ["darwin", "linux"];

export const desktopRuntimeHost = DESKTOP_RUNTIME_PLATFORMS.includes(process.platform);
