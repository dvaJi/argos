/**
 * Single audited escape hatch for coercions the compiler cannot verify.
 *
 * `x as unknown as T` chains are banned (quality/no-chained-type-assertions).
 * All coercions must go through here so they stay greppable and reviewable:
 * every call site is a deliberate trust decision that gets reviewed in
 * diffs. Prefer a parser, schema, or named type guard before reaching for
 * this — do not add new call sites without a comment justifying the cast.
 */
export function unsafeCoerce<T>(value: unknown): T {
  return value as T;
}
