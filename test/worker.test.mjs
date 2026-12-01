import assert from "node:assert/strict";
import worker, { clean, validate, buildIssue } from "../worker/worker.js";

// clean(): defuses mentions, fences, comments, images
assert.equal(clean("hi @seva", 50), "hi @​seva");
assert.equal(clean("```x```", 50), "'''x'''");
assert.ok(!clean("<!-- hack -->", 50).includes("<!--"));
assert.ok(!clean("--> x", 50).includes("-->"));
assert.ok(!clean("![a](http://x)", 50).includes("!["));
assert.equal(clean("a".repeat(100), 10).length, 10);

// validate()
assert.equal(validate(null).ok, false);
assert.equal(validate({ type: "x", what: "long enough text" }).error, "bad_type");
assert.equal(validate({ type: "bug", what: "short" }).error, "too_short");
const v = validate({ type: "bug", what: "The door is stuck in the tent", device: "phone", mode: "party", lang: "ru" });
assert.ok(v.ok); assert.equal(v.report.device, "phone"); assert.equal(v.report.mode, "party");
assert.equal(validate({ type: "idea", what: "long enough text", device: "toaster" }).report.device, "other");

// buildIssue(): labels and marker; player text cannot close the marker or add mentions
const bug = buildIssue(validate({ type: "bug", what: "Stuck --> @everyone\nline2", steps: "1. go", mountain: "Mont Blanc" }).report);
assert.deepEqual(bug.labels, ["bug", "from-web"]);
assert.ok(bug.title.startsWith("[Сайт] "));
assert.ok(!bug.body.includes("@everyone") && bug.body.includes("@​everyone"));
assert.equal((bug.body.match(/-->/g) || []).length, 1);
const idea = buildIssue(validate({ type: "idea", what: "Add Ama Dablam please" }).report);
assert.deepEqual(idea.labels, ["idea", "from-web"]);
assert.ok(idea.title.startsWith("[Идея] "));

// fetch handler
const env = { REPO: "o/r", GH_TOKEN: "t", ALLOWED_ORIGINS: "https://ok.example" };
const req = (method, path, body, origin = "https://ok.example") =>
  new Request("https://w.example" + path, { method, headers: { Origin: origin, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const good = { type: "bug", what: "The door is stuck in the tent", t: 9000 };
let r = await worker.fetch(req("OPTIONS", "/report"), env); assert.equal(r.status, 204);
r = await worker.fetch(req("OPTIONS", "/report", null, "https://evil.example"), env); assert.equal(r.status, 403);
r = await worker.fetch(req("POST", "/report", good, "https://evil.example"), env); assert.equal(r.status, 403);
r = await worker.fetch(req("POST", "/report", { ...good, t: 500 }), env); assert.equal(r.status, 429);
r = await worker.fetch(req("POST", "/report", { ...good, what: "tiny" }), env); assert.equal(r.status, 400);
r = await worker.fetch(req("POST", "/other", good), env); assert.equal(r.status, 404);
let called = 0;
globalThis.fetch = async () => { called++; return new Response("{}"); };
r = await worker.fetch(req("POST", "/report", { ...good, hp: "bot" }), env);
assert.equal(r.status, 200); assert.equal(called, 0); // honeypot: dropped silently

let sent;
globalThis.fetch = async (u, o) => { sent = { u, o }; return new Response(JSON.stringify({ number: 42 }), { status: 201 }); };
r = await worker.fetch(req("POST", "/report", good), env);
assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, id: 42 });
assert.equal(sent.u, "https://api.github.com/repos/o/r/issues");
assert.equal(sent.o.headers.Authorization, "Bearer t");
assert.deepEqual(JSON.parse(sent.o.body).labels, ["bug", "from-web"]);

// rate limit with a fake KV
const kv = { m: new Map(), async get(k) { return this.m.get(k) ?? null; }, async put(k, v) { this.m.set(k, v); } };
const env2 = { ...env, RL: kv };
const codes = [];
for (let i = 0; i < 6; i++) codes.push((await worker.fetch(req("POST", "/report", good), env2)).status);
assert.deepEqual(codes, [200, 200, 200, 200, 429, 429]);

// GitHub failure -> 502 without leaking details
globalThis.fetch = async () => new Response("secret detail", { status: 500 });
r = await worker.fetch(req("POST", "/report", good), env);
assert.equal(r.status, 502); assert.ok(!(await r.text()).includes("secret"));
console.log("worker tests: ok");
