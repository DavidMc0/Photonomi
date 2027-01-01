/** The "Connected to …" line on the builder: connecting from a link, showing what's left, and disconnecting. */
import { connectFamily, familyGateway, type FamilyGateway } from "./lib/family-gateway/client";
import { forgetConnection, loadConnection, readConnectLink, saveConnection, type Connection } from "./lib/family-gateway/connection";
import { GatewayError, isTemporary } from "./lib/family-gateway/errors";
import { formatMoney } from "./lib/family-gateway/money";
import type { Member } from "./lib/family-gateway/protocol";
import { memberMessage } from "./lib/family-gateway/upload";
import { $, setText } from "./lib/ui";

export interface FamilyAccount {
  readonly connection: Connection;
  readonly gateway: FamilyGateway;
}

let account: FamilyAccount | null = null;
let changed: () => void = () => undefined;

/** The connected account, or null. */
export const familyAccount = (): FamilyAccount | null => account;

/** Use the saved connection, and the page's connect link if it has one. `onChange` runs whenever the account does. */
export async function startFamilyAccount(onChange: () => void): Promise<void> {
  changed = onChange;
  $("b-disconnect").addEventListener("click", () => void disconnect());
  use(loadConnection());

  const link = readConnectLink(location.hash);
  if (link.status !== "none") {
    // The code is a secret, so it leaves the address bar and history before anything else happens.
    history.replaceState(history.state, "", location.pathname + location.search);
    if (link.status === "valid") await connect(link.address, link.code);
    else note("That Family account link isn't valid. Open Photonomi from your gateway page again.");
  }
  await refreshMember();
}

async function connect(address: string, code: string): Promise<void> {
  const current = account?.connection.address;
  if (current && current !== address && !confirm(`Photonomi is connected to ${current}. Switch to the Family account at ${address}?`)) return;
  note("Connecting to your Family account…");
  try {
    const connection: Connection = { address, token: await connectFamily(address, code), savedBefore: false };
    const kept = saveConnection(connection);
    use(connection);
    note(kept ? "" : "This browser won't remember your Family account after you close the page.");
  } catch (err) {
    const used = err instanceof GatewayError && err.problem.kind === "refused" && !isTemporary(err.problem);
    note(used ? "That link has expired or was already used. Open Photonomi from your gateway page again." : memberMessage(err));
  }
}

/** Ask the gateway what's left. A connection it has cancelled is forgotten. */
export async function refreshMember(): Promise<void> {
  const asked = account;
  if (!asked) return;
  try {
    const member = await asked.gateway.me();
    if (account === asked) showMember(member);
  } catch (err) {
    if (account !== asked) return;
    if (err instanceof GatewayError && err.problem.kind === "refused" && err.problem.code === "not_connected") {
      forgetConnection();
      use(null);
      note(err.message);
    } else {
      setText($("b-account-text"), "Your Family account can't be reached just now.");
    }
  }
}

export function showMember({ gatewayName, allowanceLeft }: Member): void {
  setText($("b-account-text"), `Connected to ${gatewayName}: ${formatMoney(allowanceLeft)} left`);
}

/** Remember that an album has been saved, so the first-save warning isn't repeated. */
export function rememberSaved(): void {
  if (!account || account.connection.savedBefore) return;
  account = { ...account, connection: { ...account.connection, savedBefore: true } };
  saveConnection(account.connection);
}

async function disconnect(): Promise<void> {
  const leaving = account;
  if (!leaving) return;
  forgetConnection();
  use(null);
  note("Disconnected.");
  try {
    await leaving.gateway.disconnect();
  } catch {
    note("Disconnected in this browser, but the gateway couldn't be told. Ask the person who runs it to remove Photonomi there too.");
  }
}

function use(connection: Connection | null): void {
  account = connection && { connection, gateway: familyGateway(connection) };
  $("b-account").hidden = !account;
  $("b-account").title = connection?.address ?? "";
  setText($("b-account-text"), account ? "Connecting to your Family account…" : "");
  changed();
}

function note(text: string): void {
  setText($("b-account-note"), text);
  $("b-account-note").hidden = !text;
}
