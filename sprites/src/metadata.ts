/** workerd bundler replacement for @fly/sprites 0.2.3's client-signals.js. */
export const spritesSdkVersion = "0.2.3";

export function signalHeaders() {
  return { "User-Agent": `sprites-js/${spritesSdkVersion}` };
}

export function authHeaders(token: string, extra?: Record<string, string>) {
  return { ...signalHeaders(), Authorization: `Bearer ${token}`, ...extra };
}
