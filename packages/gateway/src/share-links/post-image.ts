// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sniffImageKind } from "../ocr/image-prep.js";
import { isCameraRaw } from "../shares/file-policy.js";
import { hasUnconfirmedProcessCleanup } from "../process-launcher/index.js";
import { linkedInPost } from "./identity.js";
import { checkPage, Refused, type ReadPublic } from "./public.js";
import type { OcrFn } from "@omnesis/core";

// Only a single still published for an individual post. Do not follow arbitrary
// OG images, avatar links, galleries, video files or redirects to other assets.
function trustedImage(post: URL, image: URL): boolean {
  if (["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(post.hostname))
    return (
      /^\/\w+\/status\/\d+\/?$/.test(post.pathname) &&
      image.hostname === "pbs.twimg.com" &&
      /^\/media\/[\w-]+(?:\.(?:png|jpe?g|webp))?$/i.test(image.pathname)
    );
  if (["instagram.com", "www.instagram.com"].includes(post.hostname))
    return (
      /^\/p\/[\w-]+\/?$/.test(post.pathname) &&
      /^scontent[\w-]*\.cdninstagram\.com$/.test(image.hostname) &&
      /^\/v\/[\w.-]+\/[\w.-]+\.(?:png|jpe?g|webp)$/i.test(image.pathname)
    );
  return (
    linkedInPost(post) &&
    image.hostname === "media.licdn.com" &&
    /^\/dms\/image\/(?:v\d+\/)?[\w-]+\/feedshare-shrink_/.test(image.pathname)
  );
}

// Instagram publishes short-lived, signed photo URLs. Only the verified
// helper's thumbnail for a canonical post may include these opaque CDN
// parameters. User URLs, HTML and redirects never get this exception.
function checkInstagramThumbnail(image: URL) {
  const keys = new Set([
    "stp",
    "ig_cache_key",
    "ccb",
    "efg",
    "oh",
    "oe",
    "_nc_cat",
    "_nc_map",
    "_nc_sid",
    "_nc_ohc",
    "_nc_oc",
    "_nc_zt",
    "_nc_ht",
    "_nc_gid",
    "_nc_ss",
    "_nc_ct",
  ]);
  const params = image.searchParams;
  if (
    image.href.length > 4096 ||
    image.hash ||
    !/^scontent-[a-z0-9-]+\.cdninstagram\.com$/.test(image.hostname) ||
    !/^\/v\/t\d+(?:\.\d+)?-\d+\/\d+_\d+_\d+_n\.(?:jpg|webp)$/.test(image.pathname) ||
    params.get("_nc_ht") !== image.hostname ||
    !/^[\w-]{32,100}$/.test(params.get("oh") ?? "") ||
    !/^[a-f0-9]{8}$/i.test(params.get("oe") ?? "")
  )
    throw new Refused();
  for (const [key, value] of params) {
    if (!keys.delete(key) || !/^[a-z0-9_.=~-]{1,512}$/i.test(value)) throw new Refused();
  }
  const asset = new URL(image);
  asset.search = "";
  checkPage(asset);
}

export async function postImageText(
  post: URL,
  candidate: string,
  read: ReadPublic,
  ocr: OcrFn,
  signal: AbortSignal,
  helperThumbnail: boolean,
): Promise<string | undefined> {
  try {
    signal.throwIfAborted();
    const image = new URL(candidate);
    const check = (url: URL) => {
      if (url.href !== image.href || !trustedImage(post, url)) throw new Refused();
      if (helperThumbnail && url.hostname.endsWith(".cdninstagram.com") && url.search)
        checkInstagramThumbnail(url);
      else checkPage(url);
    };
    check(image);
    const { body, type } = await read(image, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      check,
      limit: (mime) =>
        ["image/jpeg", "image/png", "image/webp"].includes(mime) ? 5 * 1024 * 1024 : 0,
    });
    signal.throwIfAborted();
    if (isCameraRaw(body) || "image/" + sniffImageKind(body) !== type) throw new Refused();
    const result = await ocr(body, type);
    signal.throwIfAborted();
    return result?.text.trim();
  } catch (error) {
    signal.throwIfAborted();
    if (hasUnconfirmedProcessCleanup(error)) throw error;
    // Missing or ineligible images do not invalidate a public text preview.
    return undefined;
  }
}
