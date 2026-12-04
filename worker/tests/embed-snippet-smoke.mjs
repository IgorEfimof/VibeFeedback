import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const match = html.match(/function buildEmbedSnippet\(publicId,baseUrl\)\s*\{[\s\S]*?\n\}/);
assert.ok(match, "buildEmbedSnippet must exist");
const context = { encodeURIComponent };
vm.createContext(context);
vm.runInContext(match[0], context);

const snippet = vm.runInContext(
  'buildEmbedSnippet("project / id", "https://vibefeedback.pages.dev/")',
  context
);
assert.match(snippet, /<iframe/);
assert.match(snippet, /https:\/\/vibefeedback\.pages\.dev\/\?project=project%20%2F%20id#embed/);
assert.match(snippet, /title="Форма обратной связи VibeFeedback"/);
assert.match(snippet, /loading="lazy"/);
console.log("Project-specific embed snippet smoke test passed.");
