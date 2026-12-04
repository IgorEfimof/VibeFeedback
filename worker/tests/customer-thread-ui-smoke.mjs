import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const refreshMatch = html.match(/async function refreshCustomerThread\(\)\s*\{[\s\S]*?\n\}\nasync function openCustomerThread/);
const openMatch = html.match(/async function openCustomerThread\(token\)\s*\{[\s\S]*?\n\}\nasync function sendCustomerReply/);

assert.ok(refreshMatch, "refreshCustomerThread must exist in the customer page");
assert.ok(openMatch, "openCustomerThread must exist in the customer page");

const button = { disabled: false, textContent: "↻ Обновить переписку" };
const status = { hidden: true, textContent: "" };
const compose = { style: { display: "" } };
const header = { style: { display: "" } };
const main = { style: { display: "" } };
const fab = { style: { display: "" } };
const thread = { hidden: true };
const responses = [
  new TypeError("Network connection failed"),
  { ok: true, json: async () => ({ ok: true, thread: { replies: [] } }) }
];
let rendered = 0;

const context = {
  API_BASE: "",
  customerThreadToken: "",
  document: {
    getElementById(id) {
      return {
        "customer-thread-refresh": button,
        "customer-thread-status": status,
        "fab": fab,
        "customer-thread": thread
      }[id] || null;
    },
    querySelector(selector) {
      return {
        ".customer-compose": compose,
        ".site-head": header,
        "main": main
      }[selector] || null;
    }
  },
  fetch: async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  },
  renderCustomerThread() { rendered += 1; }
};

vm.createContext(context);
vm.runInContext(refreshMatch[0].replace(/\nasync function openCustomerThread$/, ""), context);
vm.runInContext(openMatch[0].replace(/\nasync function sendCustomerReply$/, ""), context);

const opened = await vm.runInContext('openCustomerThread("test-token")', context);
assert.equal(opened, undefined);
assert.equal(compose.style.display, "none", "reply form must stay hidden when the first load fails");
assert.equal(status.hidden, false, "network failure must be announced to the customer");
assert.match(status.textContent, /Проверьте соединение/);
assert.equal(button.disabled, false, "refresh button must be restored after failure");
assert.equal(button.textContent, "↻ Обновить переписку");

const recovered = await vm.runInContext("refreshCustomerThread()", context);
assert.equal(recovered, true, "manual retry must recover the conversation");
assert.equal(status.hidden, true, "status message must clear after recovery");
assert.equal(compose.style.display, "", "reply form must appear after successful recovery");
assert.equal(rendered, 1, "conversation must render after recovery");

console.log("Customer thread UI recovery smoke test passed.");
