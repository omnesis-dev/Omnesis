// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Local identifiers remain useful when a post disappears. Never imply that
 * a time marker is a viewing position, or that the sender visited a place. */
function marker(value: string): string | undefined {
  if (!value || value.length > 24) return;
  const duration = value.match(/^(?:(\d{1,4})h)?(?:(\d{1,4})m)?(?:(\d{1,7})s?)?$/);
  const pieces = value.split(":");
  let seconds: number;
  if (duration)
    seconds =
      Number(duration[1] ?? 0) * 3600 + Number(duration[2] ?? 0) * 60 + Number(duration[3] ?? 0);
  else if (pieces.length <= 3 && pieces.every((s) => /^\d{1,3}$/.test(s)))
    seconds = pieces.reduce((n, s) => n * 60 + Number(s), 0);
  else return;
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function describeSharedLink(raw: string): string {
  if (!URL.canParse(raw)) return "";
  const url = new URL(raw);
  const host = url.hostname.replace(/^(?:www|m)\./, "");
  const path = url.pathname;
  const lines: string[] = [];
  if (host === "youtube.com" || host === "youtu.be") {
    const id =
      host === "youtu.be"
        ? path.slice(1)
        : path === "/watch"
          ? url.searchParams.get("v")
          : path.match(/^\/(?:embed|shorts)\/([\w-]+)\/?$/)?.[1];
    if (id && /^[\w-]{11}$/.test(id)) lines.push("YouTube video: " + id);
  }
  const patterns: [string, string, RegExp][] = [
    ["vimeo.com", "Vimeo video", /^\/(\d+)\/?$/],
    ["tiktok.com", "TikTok video", /^\/@[\w.-]+\/video\/(\d+)/],
    ["x.com", "X post", /^\/\w+\/status\/(\d+)/],
    ["twitter.com", "X post", /^\/\w+\/status\/(\d+)/],
    ["instagram.com", "Instagram post", /^\/(?:p|reel|tv)\/([\w-]+)/],
    ["instagram.com", "Instagram story", /^\/stories\/[\w.]+\/(\d+)/],
    ["reddit.com", "Reddit discussion", /^\/r\/\w+\/comments\/(\w+)/],
    ["reddit.com", "Reddit comment", /^\/r\/\w+\/comments\/\w+\/[^/]+\/(\w+)/],
    ["bsky.app", "Bluesky post", /^\/profile\/[\w.-]+\/post\/([\w-]+)/],
    ["doi.org", "DOI", /^\/(10\.\d{4,9}\/[\w./-]+)/],
    ["arxiv.org", "arXiv", /^\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/],
    ["github.com", "GitHub", /^\/([\w.-]+\/[\w.-]+\/(?:issues|pull|commit)\/\w+)/],
    ["open.spotify.com", "Spotify", /^\/((?:episode|track|album)\/[a-zA-Z0-9]+)/],
    ["podcasts.apple.com", "Podcast episode", /[?&]i=(\d+)/],
  ];
  for (const [name, label, expression] of patterns) {
    if (host !== name) continue;
    const id = expression.exec(path + url.search)?.[1];
    if (id) lines.push(label + ": " + id);
  }
  const time = marker(
    url.searchParams.get("t") ??
      url.searchParams.get("start") ??
      new URLSearchParams(url.hash.slice(1)).get("t") ??
      "",
  );
  if (time) lines.push("Shared time marker: " + time);
  const linesRange = url.hash.match(/^#L(\d+)(?:-L(\d+))?$/);
  if (linesRange) lines.push("Lines: " + linesRange.slice(1).filter(Boolean).join("–"));
  return lines.join("\n");
}
