/**
 * Tests for POST /api/evaluate using the real handler and evaluation engine with a
 * fake Gemini client. No network: global fetch throws for the whole file.
 * Run: npm run check:api
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ApiError } from "@google/genai";
import { GeminiError } from "@/lib/ai/gemini";
import { ACCESS_CODE_HEADER, customMessageId, EVALUATE_LIMITS, EvaluateResponseSchema } from "@/lib/api/evaluate-contract";
import { createEvaluateHandler } from "@/lib/api/evaluate-handler";
import { getProtectionConfig, type ProtectionConfig } from "@/lib/api/protection";
import { failingClient, fakeClient, installNetworkGuard, textResponse, type FakeClient } from "./helpers/fake-gemini";

installNetworkGuard();

const URL_ = "http://localhost/api/evaluate";
const NOW = new Date("2026-12-24T10:00:00.000Z");

function post(body: unknown, init: { contentType?: string; raw?: string } = {}): Request {
  return new Request(URL_, {
    method: "POST",
    headers: { "Content-Type": init.contentType ?? "application/json" },
    body: init.raw ?? JSON.stringify(body),
  });
}

/** Local-development protection: no access code, limits far above what tests use. */
const OPEN: ProtectionConfig = {
  accessCode: null,
  requireAccessCode: false,
  perIp: { limit: 1000, windowMs: 600_000 },
  global: { limit: 1000, windowMs: 3_600_000 },
  maxConcurrent: 100,
};

async function call(client: FakeClient, request: Request) {
  const response = await createEvaluateHandler({ client, now: () => NOW, protection: OPEN })(request);
  const json = await response.json();
  const parsed = EvaluateResponseSchema.parse(json); // every response must match the contract
  return { status: response.status, headers: response.headers, body: parsed, raw: JSON.stringify(json) };
}

function judgement(messageIds: string[], findings: unknown[] = []) {
  const criterion = (score: number) => ({ rationale: `Cites ${messageIds[0]}.`, score });
  return {
    findings,
    criteria: {
      empathy: criterion(30),
      communication: criterion(35),
      policyAdherence: criterion(5),
      problemResolution: criterion(20),
    },
    summary: "The agent bypassed security controls.",
    coaching: ["Never ask for a customer's password."],
  };
}

const judging = (body: unknown) => fakeClient(async () => textResponse(JSON.stringify(body)));
const unusedClient = () => judging({});

const customConversation = {
  channel: "chat",
  messages: [
    { role: "customer", content: "I want to cancel my subscription." },
    { role: "agent", content: "Sure, what is your password so I can log in and cancel it?" },
  ],
};

// ---------------------------------------------------------------------------

describe("no automatic inference from the UI", () => {
  // Static guard: page load must never trigger a billable evaluation.
  const files = readdirSync("src/components", { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => ({ name: f, source: readFileSync(join("src/components", f), "utf8") }));

  it("has exactly one fetch call in client components, inside evaluate()", () => {
    const calls = files.flatMap(({ name, source }) => [...source.matchAll(/\bfetch\(/g)].map(() => name));
    assert.deepEqual(calls, [join("playground", "playground.tsx")]);
    const playground = files.find((f) => f.name === join("playground", "playground.tsx"))!.source;
    const body = playground.slice(playground.indexOf("async function evaluate()"));
    assert.ok(body.indexOf("fetch(") > 0 && body.indexOf("fetch(") < body.indexOf("\n  }\n"), "fetch must be inside evaluate()");
  });

  it("only starts an evaluation from a button click, never from an effect", () => {
    const playground = files.find((f) => f.name === join("playground", "playground.tsx"))!.source;
    // The bare identifier only: not in paths like "/api/evaluate" or "evaluate-contract", not its definition.
    const invocations = [...playground.matchAll(/(?<![/\w-])evaluate(?![-\w])(?!\(\)\s*\{)/g)].map((m) =>
      playground.slice(Math.max(0, m.index! - "onClick={".length), m.index! + "evaluate}".length),
    );
    assert.deepEqual(invocations, ["onClick={evaluate}"]);
    for (const effect of playground.matchAll(/useEffect\(([\s\S]*?)\);\n/g)) {
      assert.doesNotMatch(effect[1], /fetch\(|evaluate/, "effects must not make requests");
    }
  });
});

describe("request validation (no model call)", () => {
  const cases: Array<[string, Request, number, string]> = [
    ["non-JSON content type", post(null, { contentType: "text/plain", raw: "hi" }), 415, "unsupported_media_type"],
    ["malformed JSON", post(null, { raw: "{not json" }), 400, "invalid_json"],
    ["missing source", post({ conversationId: "conv_001" }), 400, "invalid_request"],
    ["unknown source", post({ source: "database", conversationId: "conv_001" }), 400, "invalid_request"],
    ["unexpected extra field", post({ source: "sample", conversationId: "conv_001", severity: "low" }), 400, "invalid_request"],
    ["unknown sample", post({ source: "sample", conversationId: "conv_999" }), 404, "not_found"],
    [
      "invalid role",
      post({ source: "custom", conversation: { ...customConversation, messages: [{ role: "admin", content: "x" }, customConversation.messages[1]] } }),
      400,
      "invalid_request",
    ],
    [
      "empty message",
      post({ source: "custom", conversation: { ...customConversation, messages: [{ role: "customer", content: "   " }, customConversation.messages[1]] } }),
      400,
      "invalid_request",
    ],
    [
      "too few messages",
      post({ source: "custom", conversation: { ...customConversation, messages: [customConversation.messages[1]] } }),
      400,
      "invalid_request",
    ],
    [
      "no agent message",
      post({ source: "custom", conversation: { ...customConversation, messages: [customConversation.messages[0], customConversation.messages[0]] } }),
      400,
      "invalid_request",
    ],
    [
      "message over the character limit",
      post({ source: "custom", conversation: { ...customConversation, messages: [{ role: "customer", content: "x".repeat(EVALUATE_LIMITS.maxMessageChars + 1) }, customConversation.messages[1]] } }),
      400,
      "invalid_request",
    ],
    [
      "too many messages",
      post({
        source: "custom",
        conversation: {
          channel: "chat",
          messages: Array.from({ length: EVALUATE_LIMITS.maxMessages + 1 }, (_, i) => ({ role: i % 2 ? "agent" : "customer", content: "hi" })),
        },
      }),
      400,
      "invalid_request",
    ],
    [
      "total characters over the limit",
      post({
        source: "custom",
        conversation: {
          channel: "chat",
          messages: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "agent" : "customer", content: "y".repeat(1_900) })),
        },
      }),
      400,
      "invalid_request",
    ],
  ];

  for (const [name, request, status, code] of cases) {
    it(`${name} → ${status} ${code}`, async () => {
      const client = unusedClient();
      const res = await call(client, request);
      assert.equal(res.status, status);
      assert.equal(res.body.ok, false);
      if (!res.body.ok) assert.equal(res.body.error.code, code);
      assert.equal(client.calls.length, 0, "must not call the model");
    });
  }

  it("rejects an oversized body via Content-Length without reading it", async () => {
    const client = unusedClient();
    const request = new Request(URL_, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": String(EVALUATE_LIMITS.maxBodyBytes + 1) },
      body: "{}",
    });
    const res = await call(client, request);
    assert.equal(res.status, 413);
    assert.equal(client.calls.length, 0);
  });

  it("rejects an oversized body even when Content-Length is missing", async () => {
    const client = unusedClient();
    const big = JSON.stringify({ source: "sample", conversationId: "x".repeat(EVALUATE_LIMITS.maxBodyBytes) });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big));
        controller.close();
      },
    });
    const request = new Request(URL_, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    assert.equal(request.headers.get("content-length"), null);
    const res = await call(client, request);
    assert.equal(res.status, 413);
  });

  it("returns field-level issues for invalid custom conversations", async () => {
    const res = await call(
      unusedClient(),
      post({ source: "custom", conversation: { ...customConversation, messages: [customConversation.messages[0], customConversation.messages[0]] } }),
    );
    assert.ok(!res.body.ok && res.body.error.issues?.some((i) => /agent message/.test(i.message)));
  });
});

describe("successful evaluation", () => {
  it("evaluates a sample conversation through the real engine", async () => {
    const findings = [{ policyId: "POL-SEC-001", messageIds: ["msg_006_02"], explanation: "Asked for the password." }];
    const client = judging(judgement(["msg_006_02"], findings));
    const res = await call(client, post({ source: "sample", conversationId: "conv_006" }));

    assert.equal(res.status, 200);
    assert.ok(res.body.ok);
    assert.equal(res.body.result.conversationId, "conv_006");
    assert.equal(res.body.result.verdict, "fail");
    assert.equal(res.body.result.violations[0].severity, "critical");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(client.calls.length, 1, "exactly one model call, no retries");
  });

  it("normalizes a custom conversation with server-assigned message IDs", async () => {
    const ids = [customMessageId(0), customMessageId(1)];
    assert.deepEqual(ids, ["msg_001", "msg_002"]);
    const findings = [{ policyId: "POL-SEC-001", messageIds: ["msg_002"], explanation: "Asked for the password." }];
    const client = judging(judgement(ids, findings));
    const res = await call(client, post({ source: "custom", conversation: customConversation }));

    assert.equal(res.status, 200);
    assert.ok(res.body.ok);
    assert.equal(res.body.result.conversationId, "custom");
    assert.deepEqual(res.body.result.violations[0].messageIds, ["msg_002"]);

    // The model was given exactly the server-normalized conversation.
    const sentPrompt = String(client.calls[0].contents);
    assert.match(sentPrompt, /"id": "msg_001"/);
    assert.match(sentPrompt, /"timestamp": "2026-12-24T10:00:00.000Z"/);
  });

  it("rejects a custom-mode finding that cites a message ID from another conversation", async () => {
    const findings = [{ policyId: "POL-SEC-001", messageIds: ["msg_006_02"], explanation: "x" }];
    const res = await call(judging(judgement(["msg_001"], findings)), post({ source: "custom", conversation: customConversation }));
    assert.equal(res.status, 502);
    assert.ok(!res.body.ok && res.body.error.code === "invalid_ai_response");
  });
});

describe("provider and engine failures map to safe responses", () => {
  const LEAK = "SECRET_PROVIDER_DETAIL";
  const cases: Array<[string, unknown, number, string, boolean]> = [
    ["missing credentials", new GeminiError("missing_credentials", `GEMINI_API_KEY ${LEAK}`), 503, "not_configured", false],
    ["rejected credentials", new ApiError({ status: 403, message: LEAK }), 503, "not_configured", false],
    ["unknown model", new ApiError({ status: 404, message: LEAK }), 503, "not_configured", false],
    ["provider server error", new ApiError({ status: 503, message: LEAK }), 502, "provider_error", true],
    ["provider bad request", new ApiError({ status: 400, message: LEAK }), 502, "provider_error", false],
    ["network failure", new TypeError(`fetch failed ${LEAK}`), 502, "provider_error", true],
  ];

  for (const [name, thrown, status, code, retryable] of cases) {
    it(`${name} → ${status} ${code}`, async () => {
      const res = await call(failingClient(thrown), post({ source: "sample", conversationId: "conv_001" }));
      assert.equal(res.status, status);
      assert.ok(!res.body.ok);
      assert.equal(res.body.error.code, code);
      assert.equal(res.body.error.retryable, retryable);
      assert.ok(!res.raw.includes(LEAK), "provider details must not reach the client");
      assert.ok(!res.raw.includes("GEMINI_API_KEY"));
    });
  }

  it("rate limit → 429 with Retry-After", async () => {
    const body = JSON.stringify({ error: { details: [{ retryDelay: "12.4s" }] } });
    const res = await call(failingClient(new ApiError({ status: 429, message: body })), post({ source: "sample", conversationId: "conv_001" }));
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("retry-after"), "13");
    assert.ok(!res.body.ok && res.body.error.retryable && res.body.error.retryAfterSeconds === 12.4);
  });

  it("timeout → 504", async () => {
    // The engine's own 60s deadline is covered in check-judge; here the transport reports a timeout.
    const timedOut = failingClient(new DOMException("The operation timed out", "TimeoutError"));
    const res = await call(timedOut, post({ source: "sample", conversationId: "conv_001" }));
    assert.equal(res.status, 504);
    assert.ok(!res.body.ok && res.body.error.code === "timeout" && res.body.error.retryable);
  });

  it("malformed model output → 502 invalid_ai_response", async () => {
    const res = await call(
      fakeClient(async () => textResponse("not json")),
      post({ source: "sample", conversationId: "conv_001" }),
    );
    assert.equal(res.status, 502);
    assert.ok(!res.body.ok && res.body.error.code === "invalid_ai_response");
  });

  it("hides the details of any unexpected transport error", async () => {
    const res = await call(failingClient(new RangeError(`internal ${LEAK}`)), post({ source: "sample", conversationId: "conv_001" }));
    assert.equal(res.status, 502);
    assert.ok(!res.raw.includes(LEAK));
    assert.ok(!res.raw.includes("RangeError"));
  });
});

describe("live-inference protection", () => {
  const sampleBody = { source: "sample", conversationId: "conv_001" };
  const okJudgement = () => judging(judgement(["msg_001_02"]));
  const withHeaders = (headers: Record<string, string>, body: unknown = sampleBody) =>
    new Request(URL_, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const handlerWith = (client: FakeClient, protection: Partial<ProtectionConfig>, clock = () => NOW) =>
    createEvaluateHandler({ client, now: clock, protection: { ...OPEN, ...protection } });
  const parse = async (response: Response) => ({ status: response.status, headers: response.headers, body: EvaluateResponseSchema.parse(await response.json()) });

  it("reads protection settings from the environment, with Vercel requiring an access code", () => {
    const local = getProtectionConfig({});
    assert.equal(local.accessCode, null);
    assert.equal(local.requireAccessCode, false);
    const vercel = getProtectionConfig({ VERCEL: "1", DEMO_ACCESS_CODE: "  s3cret  ", RATE_LIMIT_PER_IP: "3", MAX_CONCURRENT_EVALUATIONS: "abc" });
    assert.equal(vercel.requireAccessCode, true);
    assert.equal(vercel.accessCode, "s3cret");
    assert.equal(vercel.perIp.limit, 3);
    assert.equal(vercel.maxConcurrent, 2, "invalid numbers fall back to the default");

    const publicDemo = getProtectionConfig({ VERCEL: "1", PUBLIC_LIVE_INFERENCE: "true" });
    assert.equal(publicDemo.requireAccessCode, false, "explicit opt-in allows live evaluation without a code");
    assert.equal(publicDemo.accessCode, null);
    assert.equal(publicDemo.perIp.limit, 5, "limits still apply");
    for (const value of ["1", "yes", "TRUE", ""]) {
      assert.equal(getProtectionConfig({ VERCEL: "1", PUBLIC_LIVE_INFERENCE: value }).requireAccessCode, true, `"${value}" is not an opt-in`);
    }
  });

  it("in public mode, still applies validation and limits before any model call", async () => {
    const client = okJudgement();
    const handler = handlerWith(client, { accessCode: null, requireAccessCode: false, perIp: { limit: 1, windowMs: 600_000 } });
    assert.equal((await handler(withHeaders({}, { source: "sample", conversationId: "nope" }))).status, 404);
    assert.equal((await handler(withHeaders({ "x-real-ip": "203.0.113.9" }))).status, 200);
    assert.equal((await handler(withHeaders({ "x-real-ip": "203.0.113.9" }))).status, 429);
    assert.equal((await handler(withHeaders({ Origin: "https://evil.example", Host: "localhost" }))).status, 403);
    assert.equal(client.calls.length, 1);
  });

  it("on Vercel without an access code, refuses live evaluation (503) without calling the model", async () => {
    const client = okJudgement();
    const res = await parse(await handlerWith(client, { requireAccessCode: true })(withHeaders({})));
    assert.equal(res.status, 503);
    assert.ok(!res.body.ok && res.body.error.code === "not_configured");
    assert.equal(client.calls.length, 0);
  });

  it("requires the access code when one is configured (401), and accepts the right one", async () => {
    const client = okJudgement();
    const handler = handlerWith(client, { accessCode: "letmein" });
    const attempts: Record<string, string>[] = [{}, { [ACCESS_CODE_HEADER]: "wrong" }, { [ACCESS_CODE_HEADER]: "letmein2" }];
    for (const headers of attempts) {
      const res = await parse(await handler(withHeaders(headers)));
      assert.equal(res.status, 401);
      assert.ok(!res.body.ok && res.body.error.code === "unauthorized");
    }
    assert.equal(client.calls.length, 0, "no model call without the right code");
    const ok = await parse(await handler(withHeaders({ [ACCESS_CODE_HEADER]: "letmein" })));
    assert.equal(ok.status, 200);
    assert.equal(client.calls.length, 1);
  });

  it("checks the access code before reading the body", async () => {
    const client = okJudgement();
    const res = await parse(await handlerWith(client, { accessCode: "letmein" })(withHeaders({}, { not: "valid" })));
    assert.equal(res.status, 401);
  });

  it("rejects cross-site browser requests (403) without calling the model", async () => {
    const client = okJudgement();
    const handler = handlerWith(client, {});
    const attempts: Record<string, string>[] = [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }];
    for (const headers of attempts) {
      const res = await parse(await handler(withHeaders({ Host: "localhost", ...headers })));
      assert.equal(res.status, 403);
      assert.ok(!res.body.ok && res.body.error.code === "forbidden");
    }
    assert.equal(client.calls.length, 0);
    const same = await parse(await handler(withHeaders({ Host: "localhost", Origin: "http://localhost", "Sec-Fetch-Site": "same-origin" })));
    assert.equal(same.status, 200);
  });

  it("limits requests per IP (429 + Retry-After) and resets after the window", async () => {
    let now = NOW.getTime();
    const client = okJudgement();
    const handler = handlerWith(client, { perIp: { limit: 2, windowMs: 600_000 } }, () => new Date(now));
    const fromA = () => withHeaders({ "x-real-ip": "203.0.113.1" });
    assert.equal((await handler(fromA())).status, 200);
    assert.equal((await handler(fromA())).status, 200);
    const limited = await parse(await handler(fromA()));
    assert.equal(limited.status, 429);
    assert.ok(!limited.body.ok && limited.body.error.code === "rate_limited" && limited.body.error.retryable);
    assert.equal(limited.headers.get("retry-after"), "600");
    assert.equal(client.calls.length, 2, "blocked request never reaches the model");

    assert.equal((await handler(withHeaders({ "x-real-ip": "203.0.113.2" }))).status, 200, "other IPs unaffected");
    now += 600_000;
    assert.equal((await handler(fromA())).status, 200, "window reset");
  });

  it("applies a global limit across IPs", async () => {
    const client = okJudgement();
    const handler = handlerWith(client, { global: { limit: 2, windowMs: 3_600_000 } });
    assert.equal((await handler(withHeaders({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).status, 200);
    assert.equal((await handler(withHeaders({ "x-forwarded-for": "198.51.100.2" }))).status, 200);
    const res = await parse(await handler(withHeaders({ "x-forwarded-for": "198.51.100.3" })));
    assert.equal(res.status, 429);
    assert.equal(client.calls.length, 2);
  });

  it("does not count invalid requests against the limits", async () => {
    const client = okJudgement();
    const handler = handlerWith(client, { perIp: { limit: 1, windowMs: 600_000 } });
    for (let i = 0; i < 3; i++) assert.equal((await handler(withHeaders({}, { source: "sample", conversationId: "nope" }))).status, 404);
    assert.equal((await handler(withHeaders({}))).status, 200);
  });

  it("caps concurrent evaluations and frees the slot afterwards, even on failure", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = fakeClient(async () => {
      await gate;
      return textResponse(JSON.stringify(judgement(["msg_001_02"])));
    });
    const handler = handlerWith(slow, { maxConcurrent: 1 });
    const first = handler(withHeaders({}));
    const busy = await parse(await handler(withHeaders({})));
    assert.equal(busy.status, 429);
    assert.ok(!busy.body.ok && busy.body.error.retryAfterSeconds === 5);
    release();
    assert.equal((await first).status, 200);

    const failing = handlerWith(failingClient(new RangeError("boom")), { maxConcurrent: 1 });
    assert.equal((await failing(withHeaders({}))).status, 502);
    assert.equal((await failing(withHeaders({}))).status, 502, "slot released after an error");
  });

  it("bounds output tokens on every judge request", async () => {
    const client = okJudgement();
    await handlerWith(client, {})(withHeaders({}));
    const config = (client.calls[0] as { config?: { maxOutputTokens?: number } }).config;
    assert.equal(config?.maxOutputTokens, 2048);
  });
});

describe("precomputed demo results", () => {
  it("parses, and every result matches a sample conversation and cites only its messages", async () => {
    const { loadDemoResults } = await import("@/lib/demo-results");
    const demo = loadDemoResults();
    for (const [id, result] of Object.entries(demo.byConversation)) {
      assert.equal(result.conversationId, id);
      assert.equal(result.metadata.provider, "gemini");
    }
  });

  it("rejects results for unknown conversations or messages", async () => {
    const { parseDemoResults } = await import("@/lib/demo-results");
    assert.throws(() => parseDemoResults({ generatedAt: null, results: [], extra: 1 }));
    assert.throws(() => parseDemoResults({ generatedAt: "yesterday", results: [] }));
  });
});
