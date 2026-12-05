/**
 * Album viewer. For now it only checks the link and the connection; opening an
 * album (wrapper chunk → index → thumbnail grid) comes in milestone 4.
 */
import { describeError, getClient } from "./lib/client";
import { $, setText } from "./lib/ui";

const key = location.hash.slice(1);
setText(
  $("v-message"),
  key ? "This link holds an album key. Opening albums isn't built yet." : "No album in this link. A shared album link ends in # followed by its key.",
);

const button = $<HTMLButtonElement>("v-test");
button.addEventListener("click", async () => {
  button.disabled = true;
  setText($("v-result"), "Connecting to Autonomi…");
  const start = performance.now();
  try {
    await getClient((e) => e.status === "running" && setText($("v-result"), e.message));
    setText($("v-result"), `Connected in ${Math.round(performance.now() - start).toLocaleString("en-US")} ms.`);
  } catch (err) {
    const info = describeError(err);
    setText($("v-result"), `Couldn't connect: ${info.message} (${info.code})`);
    button.disabled = false;
  }
});
