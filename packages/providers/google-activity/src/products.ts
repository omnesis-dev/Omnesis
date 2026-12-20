// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Google products whose activity this source reads.
 *
 * Each is one Data Portability resource group, consented to separately on
 * Google's screen and exported by its own archive job. All five export the
 * same "My Activity" record shape, which is why one source covers them.
 */
export const PRODUCTS = ["search", "youtube", "maps", "play", "shopping"] as const;

export type Product = (typeof PRODUCTS)[number];

const SCOPE_PREFIX = "https://www.googleapis.com/auth/dataportability.";

interface ProductInfo {
  /** The resource group named in an export request. */
  resource: string;
  /** The name an owner knows the product by. */
  label: string;
}

const INFO: Record<Product, ProductInfo> = {
  search: { resource: "myactivity.search", label: "Google Search" },
  youtube: { resource: "myactivity.youtube", label: "YouTube" },
  maps: { resource: "myactivity.maps", label: "Google Maps" },
  play: { resource: "myactivity.play", label: "Google Play" },
  shopping: { resource: "myactivity.shopping", label: "Google Shopping" },
};

export function isProduct(value: unknown): value is Product {
  return typeof value === "string" && (PRODUCTS as readonly string[]).includes(value);
}

export function productResource(product: Product): string {
  return INFO[product].resource;
}

export function productLabel(product: Product): string {
  return INFO[product].label;
}

export function productScope(product: Product): string {
  return `${SCOPE_PREFIX}${INFO[product].resource}`;
}

/** Every scope the consent screen is asked for. */
export const ALL_SCOPES: readonly string[] = PRODUCTS.map(productScope);

/** The products a space-separated OAuth `scope` value covers. */
export function productsFromScope(scope: string | undefined): Product[] {
  if (!scope) return [];
  const granted = new Set(scope.split(/\s+/u).filter(Boolean));
  return PRODUCTS.filter((product) => granted.has(productScope(product)));
}
