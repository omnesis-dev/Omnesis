// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A small type language for the desktop protocol. One definition yields the TypeScript types the
 * screens use and the C# types the native applications compile against.
 */
export type FieldType =
  | { readonly kind: "string" }
  | { readonly kind: "number" }
  | { readonly kind: "integer" }
  | { readonly kind: "boolean" }
  | { readonly kind: "enum"; readonly name: string; readonly values: readonly string[] }
  | { readonly kind: "list"; readonly of: FieldType }
  | { readonly kind: "shape"; readonly name: string; readonly fields: Fields };

export interface Field<T extends FieldType = FieldType, Optional extends boolean = boolean> {
  readonly type: T;
  readonly optional: Optional;
  readonly doc?: string;
}
export type Fields = { readonly [name: string]: Field };

type StringType = { readonly kind: "string" };
type NumberType = { readonly kind: "number" };
type IntegerType = { readonly kind: "integer" };
type BooleanType = { readonly kind: "boolean" };
type EnumType<V extends string> = {
  readonly kind: "enum";
  readonly name: string;
  readonly values: readonly V[];
};
type ListType<T extends FieldType> = { readonly kind: "list"; readonly of: T };
type ShapeType<F extends Fields> = {
  readonly kind: "shape";
  readonly name: string;
  readonly fields: F;
};

export type ValueOf<T extends FieldType> = T extends { kind: "string" }
  ? string
  : T extends { kind: "number" | "integer" }
    ? number
    : T extends { kind: "boolean" }
      ? boolean
      : T extends { kind: "enum"; values: readonly (infer V)[] }
        ? V
        : T extends { kind: "list"; of: infer I extends FieldType }
          ? readonly ValueOf<I>[]
          : T extends { kind: "shape"; fields: infer F extends Fields }
            ? ShapeOf<F>
            : never;

type OptionalNames<F extends Fields> = {
  [K in keyof F]: F[K] extends { optional: true } ? K : never;
}[keyof F];

export type ShapeOf<F extends Fields> = {
  readonly [K in Exclude<keyof F, OptionalNames<F>>]: ValueOf<F[K]["type"]>;
} & {
  readonly [K in OptionalNames<F>]?: ValueOf<F[K]["type"]> | undefined;
};

export const string: StringType = { kind: "string" };
export const number: NumberType = { kind: "number" };
export const integer: IntegerType = { kind: "integer" };
export const boolean: BooleanType = { kind: "boolean" };
export const oneOf = <const V extends string>(name: string, ...values: V[]): EnumType<V> => ({
  kind: "enum",
  name,
  values,
});
export const list = <const T extends FieldType>(of: T): ListType<T> => ({ kind: "list", of });
export const shape = <const F extends Fields>(name: string, fields: F): ShapeType<F> => ({
  kind: "shape",
  name,
  fields,
});
export const required = <const T extends FieldType>(type: T, doc?: string): Field<T, false> => ({
  type,
  optional: false,
  ...(doc === undefined ? {} : { doc }),
});
export const optional = <const T extends FieldType>(type: T, doc?: string): Field<T, true> => ({
  type,
  optional: true,
  ...(doc === undefined ? {} : { doc }),
});
