import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { randomUUID } from "node:crypto";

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


const addFeedbackStart = html.indexOf("async function addFeedback(d){");
const addFeedbackEnd = html.indexOf("\n}\n\n/* ===== Формы", addFeedbackStart);
assert.ok(addFeedbackStart >= 0 && addFeedbackEnd > addFeedbackStart, "addFeedback must exist");
const addFeedbackSource = html.slice(addFeedbackStart, addFeedbackEnd + 2);

let submittedPayload;
let submittedHeaders;
const storage = new Map();
const submissionContext = {
  URL_PROJECT_PUBLIC_ID: "project-public-test",
  API_BASE: "",
  accountState: { user: null, projects: [] },
  state: { items: [] },
  serverMode: false,
  uid: () => "fb_" + randomUUID(),
  autoTags: () => ["test"],
  autoPriority: () => "p2",
  pageLabel: () => "Форма",
  localStorage: {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value)
  },
  fetch: async (url, options) => {
    assert.equal(url, "/api/feedback");
    submittedHeaders = options.headers;
    submittedPayload = JSON.parse(options.body);
    return {
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        id: "feedback-test-id",
        created_at: "2026-12-05T00:00:00.000Z",
        tags: ["test"],
        priority: "p2",
        customer_token: "customer-thread-test-token"
      })
    };
  },
  save() {},
  renderAll() {},
  toast() {},
  Date,
  JSON,
  Object,
  String,
  Number
};
vm.createContext(submissionContext);
vm.runInContext(addFeedbackSource, submissionContext);
const savedFeedback = await vm.runInContext(
  'addFeedback({type:"idea",rating:5,text:"A real embedded form submission",email:"",page:"Форма"})',
  submissionContext
);
assert.equal(submittedPayload.project_public_id, "project-public-test",
  "The iframe project query parameter must be forwarded to the feedback API");
assert.match(submittedHeaders["Idempotency-Key"], /^fb_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
assert.equal(savedFeedback.synced, true);
assert.equal(savedFeedback.customerToken, "customer-thread-test-token");
assert.equal(savedFeedback.id, "feedback-test-id");

console.log("Embedded project submission and customer-thread token smoke test passed.");
