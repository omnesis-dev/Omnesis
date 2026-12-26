// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Local identifiers remain useful when a post disappears. Never imply that
 * a time marker is a viewing position, or that the sender visited a place. */
function marker(value: string): number | undefined {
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
  return seconds;
}

export function formatTime(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

/** Song, album and playlist pages have a strict metadata-only contract. */
export function musicPage(url: URL): boolean {
  return (
    /(?:^|\.)(?:music\.youtube\.com|music\.apple\.com|music\.amazon\.com|soundcloud\.com|deezer\.com|tidal\.com|bandcamp\.com|spotify\.link)$/i.test(
      url.hostname,
    ) ||
    (url.hostname === "open.spotify.com" && !url.pathname.startsWith("/episode/"))
  );
}

export function youtubeId(url: URL): string | undefined {
  const { hostname: host, pathname: path } = url;
  if (!["youtube.com", "m.youtube.com", "www.youtube.com", "youtu.be"].includes(host)) return;
  const id =
    host === "youtu.be"
      ? path.slice(1)
      : path === "/watch" && url.searchParams.getAll("v").length === 1
        ? url.searchParams.get("v")
        : path.match(/^\/(?:embed|shorts)\/([\w-]+)\/?$/)?.[1];
  return id && /^[\w-]{11}$/.test(id) ? id : undefined;
}

export function storyPath(url: URL): string | undefined {
  if (
    ["www.instagram.com", "instagram.com"].includes(url.hostname) &&
    url.pathname.startsWith("/stories/")
  )
    return url.pathname.replace(/\/$/, "");
  return undefined;
}

/** A LinkedIn public share slug can exceed the generic token length limit.
 * Match only the published post grammar, never opaque path components. */
export function linkedInPost(url: URL): boolean {
  return (
    ["linkedin.com", "www.linkedin.com"].includes(url.hostname) &&
    /^\/posts\/[a-z0-9.-]+_[a-z0-9_.-]+-(?:activity|share|ugcPost)-\d{16,20}-[\w-]{4}\/?$/i.test(
      url.pathname,
    ) &&
    url.pathname.length <= 350 &&
    !/[a-z0-9]{40}/i.test(url.pathname)
  );
}

export function describeSharedLink(raw: string, offsetSeconds?: number): string {
  if (!URL.canParse(raw)) return "";
  const url = new URL(raw);
  const host = url.hostname.replace(/^(?:www|m)\./, "");
  const path = url.pathname;
  const lines: string[] = [];
  const youtube = youtubeId(url);
  if (youtube) lines.push("YouTube video: " + youtube);
  const patterns: [string, string, RegExp][] = [
    ["youtube.com", "YouTube clip", /^\/clip\/([\w-]+)/],
    ["clips.twitch.tv", "Twitch clip", /^\/([\w-]+)/],
    ["twitch.tv", "Twitch clip", /^\/[\w-]+\/clip\/([\w-]+)/],
    ["twitch.tv", "Twitch video", /^\/videos\/(\d+)/],
    ["player.vimeo.com", "Vimeo video", /^\/video\/(\d+)/],
    ["vimeo.com", "Vimeo video", /^\/(\d+)\/?$/],
    ["tiktok.com", "TikTok video", /^\/@[\w.-]+\/video\/(\d+)/],
    ["x.com", "X post", /^\/i\/web\/status\/(\d+)/],
    ["x.com", "X post", /^\/\w+\/status\/(\d+)/],
    ["twitter.com", "X post", /^\/\w+\/status\/(\d+)/],
    ["instagram.com", "Instagram post", /^\/(?:p|reel|tv)\/([\w-]+)/],
    ["instagram.com", "Instagram story", /^\/stories\/[\w.]+\/(\d+)/],
    ["news.ycombinator.com", "HN item", /^\/item\?id=(\d+)/],
    [
      "linkedin.com",
      "LinkedIn activity",
      /\/(?:feed\/update\/urn:li:activity:|posts\/[^/]+-activity-)(\d+)/,
    ],
    [
      "linkedin.com",
      "LinkedIn share",
      /\/(?:feed\/update\/urn:li:share:|posts\/[^/]+-share-)(\d+)/,
    ],
    [
      "linkedin.com",
      "LinkedIn post",
      /\/(?:feed\/update\/urn:li:ugcPost:|posts\/[^/]+-ugcPost-)(\d+)/,
    ],
    ["threads.net", "Threads post", /^\/@[\w.]+\/post\/([\w-]+)/],
    ["threads.com", "Threads post", /^\/@[\w.]+\/post\/([\w-]+)/],
    ["reddit.com", "Reddit discussion", /^\/r\/\w+\/comments\/(\w+)/],
    ["reddit.com", "Reddit comment", /^\/r\/\w+\/comments\/\w+\/[^/]+\/(\w+)/],
    ["bsky.app", "Bluesky post", /^\/profile\/[\w.-]+\/post\/([\w-]+)/],
    ["doi.org", "DOI", /^\/(10\.\d{4,9}\/[\w./-]+)/],
    ["arxiv.org", "arXiv", /^\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/],
    ["github.com", "GitHub", /^\/([\w.-]+\/[\w.-]+\/(?:issues|pull|commit)\/\w+)/],
    ["github.com", "GitHub revision", /^\/([\w.-]+\/[\w.-]+\/blob\/[a-f\d]{7,40})\//i],
    ["gitlab.com", "GitLab", /^\/([\w./-]+\/-\/(?:issues|merge_requests|commit)\/\w+)/],
    ["pca.st", "Pocket Casts episode", /^\/episode\/([\w-]+)/],
    ["music.apple.com", "Apple Music album", /^\/\w+\/album\/[^/]+\/(\d+)/],
    ["music.apple.com", "Apple Music track", /[?&]i=(\d+)/],
    ["open.spotify.com", "Spotify", /^\/((?:episode|track|album|playlist)\/[a-zA-Z0-9]+)/],
    ["podcasts.apple.com", "Podcast episode", /[?&]i=(\d+)/],
  ];
  for (const [name, label, expression] of patterns) {
    if (host !== name) continue;
    const id = expression.exec(path + url.search)?.[1];
    if (id) lines.push(label + ": " + id);
  }
  // Preserve the full instance name, including subdomains, on federated links.
  const post = path.match(/^\/@[\w.-]+\/\d+\/?$/);
  if (post) lines.push("Post: " + url.hostname + path);
  const mapping =
    (host === "google.com" && path.startsWith("/maps")) ||
    host === "maps.google.com" ||
    host === "maps.apple.com";
  if (mapping) {
    for (const [key, name] of [
      ["ll", "Map pin"],
      ["q", "Map pin"],
      ["query", "Map pin"],
      ["saddr", "Origin"],
      ["daddr", "Destination"],
      ["origin", "Origin"],
      ["destination", "Destination"],
    ] as const) {
      const pair = url.searchParams
        .get(key)
        ?.match(/^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/);
      if (pair && Math.abs(Number(pair[1])) <= 90 && Math.abs(Number(pair[2])) <= 180)
        lines.push(name + ": " + pair[1] + ", " + pair[2]);
    }
  }
  const time = marker(
    url.searchParams.get("t") ??
      url.searchParams.get("start") ??
      new URLSearchParams(url.hash.slice(1)).get("t") ??
      "",
  );
  if (time !== undefined) lines.push("Shared time marker: " + formatTime(time));
  const seconds = offsetSeconds ?? time;
  if (seconds !== undefined && Number.isSafeInteger(seconds) && seconds >= 0) {
    if (youtube) lines.push("https://www.youtube.com/watch?v=" + youtube + "&t=" + seconds + "s");
    const vimeo =
      (host === "vimeo.com" || host === "player.vimeo.com") &&
      path.match(/^\/(?:video\/)?(\d+)\/?$/)?.[1];
    if (vimeo) lines.push("https://vimeo.com/" + vimeo + "#t=" + seconds + "s");
  }
  const linesRange = url.hash.match(/^#L(\d+)(?:-L?(\d+))?$/);
  if (linesRange) lines.push("Lines: " + linesRange.slice(1).filter(Boolean).join("–"));
  return lines.join("\n");
}
