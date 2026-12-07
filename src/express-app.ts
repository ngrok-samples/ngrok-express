export interface ExpressApp {
  get(setting: string): unknown;
  set(setting: string, value: unknown): unknown;
}

/**
 * Returns `app` if it's an Express app whose `trust proxy` is still the
 * default (`false`), otherwise `undefined`. Express can't tell "never set"
 * from "set to false", so an explicit `false` counts as the default; the
 * `trustProxy: false` option is the way to opt out.
 */
export function untrustedExpressApp(app: unknown): ExpressApp | undefined {
  const candidate = app as Partial<ExpressApp> & { settings?: unknown };
  const isExpress =
    typeof app === "function" &&
    typeof candidate.get === "function" &&
    typeof candidate.set === "function" &&
    typeof candidate.settings === "object";
  if (!isExpress) return undefined;
  const expressApp = candidate as ExpressApp;
  return expressApp.get("trust proxy") === false ? expressApp : undefined;
}
