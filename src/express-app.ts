export interface ExpressApp {
  get(setting: string): unknown;
  set(setting: string, value: unknown): unknown;
}

/**
 * Returns `app` as an Express app if it looks like one: a function with
 * `get`, `set`, and a `settings` object. Detecting by shape means nothing here
 * imports Express at runtime, and it works for Express 4 and 5.
 */
export function asExpressApp(app: unknown): ExpressApp | undefined {
  const candidate = app as Partial<ExpressApp> & { settings?: unknown };
  const isExpress =
    typeof app === "function" &&
    typeof candidate.get === "function" &&
    typeof candidate.set === "function" &&
    typeof candidate.settings === "object";
  return isExpress ? (candidate as ExpressApp) : undefined;
}
