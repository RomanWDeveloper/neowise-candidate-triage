import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import test from "node:test";

test("POST /api/triage", async (t) => {
  const server = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill());

  const base = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Server did not print its URL")), 5_000);
    const finish = (error, url) => {
      clearTimeout(timer);
      server.stdout.off("data", onData);
      server.off("error", onError);
      server.off("exit", onExit);
      error ? reject(error) : resolve(url);
    };
    const onData = (chunk) => {
      output += chunk;
      const url = output.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/)?.[1];
      if (url) finish(null, url);
    };
    const onError = (error) => finish(error);
    const onExit = (code) => finish(new Error(`Server exited before ready (${code})`));
    server.stdout.setEncoding("utf8");
    server.stdout.on("data", onData);
    server.on("error", onError);
    server.on("exit", onExit);
  });

  async function post(body) {
    const response = await fetch(`${base}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    return { code: response.status, json: await response.json() };
  }

  for (const [body, label] of [
    ["{}", "missing text"],
    [JSON.stringify({ text: "" }), "empty text"],
    [JSON.stringify({ text: "  " }), "blank text"],
    [JSON.stringify({ text: 42 }), "non-string text"],
    ["{broken", "invalid JSON"],
  ]) {
    assert.deepEqual(await post(body), { code: 400, json: { status: "invalid_input" } }, label);
  }

  for (const [text, topic] of [
    ["Где моя доставка?", "delivery"],
    ["Какая цена?", "pricing"],
    ["Здравствуйте", "other"],
  ]) {
    const { code, json } = await post(JSON.stringify({ text }));
    assert.equal(code, 200, text);
    assert.equal(json.status, "ready", text);
    assert.equal(json.topic, topic, text);
    assert.ok(typeof json.draft === "string" && json.draft.trim(), text);
  }

  const manual = { code: 200, json: { status: "manual_review", topic: null, draft: null } };
  for (const label of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    assert.deepEqual(await post(JSON.stringify({ text: label })), manual, label);
  }

  const start = performance.now();
  assert.deepEqual(await post(JSON.stringify({ text: "[timeout]" })), manual, "[timeout]");
  assert.ok(performance.now() - start < 900, "timeout should return well before the mock's 1200 ms delay");
});
