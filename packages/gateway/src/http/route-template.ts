// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Names a request by the pattern of its route (`/documents/:id`), never by its URL,
 * so that activity marks, metrics and audit lines group by route and carry no ids.
 *
 * Both read every route that matches the request, so they give the same answer
 * before and after `next()`, unlike `routePath(c)`, which follows the handler that is
 * currently running.
 */

import { matchedRoutes } from "hono/route";
import type { Context } from "hono";

/**
 * The pattern of the route registered for the request's method: the first match that
 * is not `use()` or `all()` middleware. Matches are in registration order, and a
 * catch-all registered later (`/portal/*`) matches too. Undefined when no such route
 * matches.
 */
export function methodRoutePattern(c: Context): string | undefined {
  return matchedRoutes(c).find((r) => r.method !== "ALL")?.path;
}

/**
 * The method route's pattern, or else the last match's: the path of an `all()` route,
 * or of the innermost middleware when no route serves the request.
 */
export function routeTemplate(c: Context): string {
  return methodRoutePattern(c) ?? matchedRoutes(c).at(-1)?.path ?? "";
}
