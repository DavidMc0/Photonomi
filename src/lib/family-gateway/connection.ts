/**
 * This browser's link to a Family Gateway: reading it from a connect link, and keeping it.
 * The token can spend the member's allowance, so it stays in localStorage and is only ever
 * sent to the gateway it came from.
 */
import { isToken } from "./protocol";

export interface Connection {
  /** The gateway's origin, e.g. "https://gateway.example". */
  readonly address: string;
  readonly token: string;
  /** An album has been saved with this connection, so the first-save warning has been seen. */
  readonly savedBefore: boolean;
}

export type ConnectLink = { readonly status: "none" } | { readonly status: "invalid" } | { readonly status: "valid"; readonly address: string; readonly code: string };

const KEY = "photonomi.family-account";
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** A gateway's origin, or null unless it's https (or http on this computer) with nothing after the host. */
export function parseGatewayAddress(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.includes(url.hostname));
  // Comparing the whole address rules out logins, paths, queries and fragments.
  return secure && url.href === `${url.origin}/` ? url.origin : null;
}

/** Read `#gateway=<address>&code=<code>`. */
export function readConnectLink(fragment: string): ConnectLink {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  const gateway = params.get("gateway");
  if (gateway === null) return { status: "none" };
  const address = parseGatewayAddress(gateway);
  const code = params.get("code");
  return address && code ? { status: "valid", address, code } : { status: "invalid" };
}

/** The saved connection, or null if there's none or it's damaged. */
export function loadConnection(): Connection | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (typeof saved !== "object" || saved === null || !("address" in saved) || !("token" in saved)) return null;
    const address = typeof saved.address === "string" ? parseGatewayAddress(saved.address) : null;
    if (!address || !isToken(saved.token)) return null;
    return { address, token: saved.token, savedBefore: "savedBefore" in saved && saved.savedBefore === true };
  } catch {
    return null;
  }
}

/** False if the browser wouldn't keep it; the connection then lasts until the page closes. */
export function saveConnection(connection: Connection): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(connection));
    return true;
  } catch {
    return false;
  }
}

export function forgetConnection(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}
