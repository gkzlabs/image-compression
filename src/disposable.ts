/**
 * v1.6.0 — Explicit Resource Management (`using`) support that stays
 * compatible with TypeScript < 5.2 (where the well-known dispose symbol does
 * not exist in the standard lib).
 *
 * - Consumers on TS 5.2+ with `lib: [... "ESNext.Disposable"]` see
 *   `{ [Symbol["dispose"]]: () => void }` (a computed unique-symbol method).
 * - Consumers on older TS (or without the disposable lib) see `{}` — the
 *   declaration parses and type-checks with `skipLibCheck: false`.
 */

type DisposeKey = SymbolConstructor extends { readonly dispose: infer S }
  ? S extends symbol
    ? S
    : never
  : never;

export type MaybeDisposable = [DisposeKey] extends [never]
  ? Record<never, never>
  : { [K in DisposeKey]: () => void };

/**
 * Runtime symbol used to attach the dispose method. Uses the engine's native
 * well-known dispose symbol when present, otherwise a registered symbol under
 * the same registry key, so polyfills that use that key still find the method.
 */
export const DISPOSE_SYMBOL: symbol =
  (Symbol as { dispose?: symbol }).dispose ?? Symbol.for('Symbol.dispose');
