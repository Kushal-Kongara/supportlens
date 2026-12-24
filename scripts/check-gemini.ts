/**
 * Mocked tests for the Gemini client. No network: global fetch is replaced with a
 * function that throws, so an accidental real (paid) call fails loudly.
 * Run: npm run check:gemini
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inspect } from "node:util";
import {
  ApiError,
  FinishReason,
  GenerateContentResponse,
  type GenerateContentParameters,
  type Model,
} from "@google/genai";
import { z } from "zod";
import {
  checkModelSupport,
  createGeminiClient,
  GeminiError,
  generateStructured,
  generateText,
  getGeminiConfig,
  type GeminiClient,
} from "@/lib/ai/gemini";

const FAKE_KEY = "AIzaFAKE_test_key_0000000000000000000";

// ---------------------------------------------------------------------------
// Network guard
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
let networkAttempts = 0;
before(() => {
  globalThis.fetch = (() => {
    networkAttempts++;
    throw new Error("Network access is not allowed in mocked tests");
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  assert.equal(networkAttempts, 0, "a test attempted a real network call");
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeResponse(fields: Partial<GenerateContentResponse>): GenerateContentResponse {
  return Object.assign(new GenerateContentResponse(), fields);
}

function textResponse(text: string, finishReason = FinishReason.STOP): GenerateContentResponse {
  return makeResponse({
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }],
    modelVersion: "fake-model-001",
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 20 },
  });
}

type FakeClient = GeminiClient & { calls: GenerateContentParameters[] };

function fakeClient(
  respond: (params: GenerateContentParameters) => Promise<GenerateContentResponse>,
  model: Partial<Model> = { name: "models/fake-model", supportedActions: ["generateContent", "countTokens"] },
): FakeClient {
  const calls: GenerateContentParameters[] = [];
  return {
    model: "fake-model",
    calls,
    generateContent: (params) => {
      calls.push(params);
      return respond(params);
    },
    getModel: async () => model as Model,
    listModels: async () => [model as Model],
  };
}

const failingClient = (error: unknown) => fakeClient(() => Promise.reject(error));

async function rejectsWith(promise: Promise<unknown>, code: GeminiError["code"]): Promise<GeminiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof GeminiError, `expected GeminiError, got ${error}`);
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`expected rejection with code ${code}`);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("configuration", () => {
  it("reports missing credentials by variable name", () => {
    assert.throws(
      () => getGeminiConfig({}),
      (e: unknown) =>
        e instanceof GeminiError &&
        e.code === "missing_credentials" &&
        /GEMINI_API_KEY, GEMINI_MODEL/.test(e.message),
    );
  });

  it("treats blank values as missing and never echoes the key", () => {
    assert.throws(
      () => getGeminiConfig({ GEMINI_API_KEY: FAKE_KEY, GEMINI_MODEL: "   " }),
      (e: unknown) => e instanceof GeminiError && /GEMINI_MODEL/.test(e.message) && !e.message.includes(FAKE_KEY),
    );
  });

  it("does not expose the API key when the client is logged or serialized", () => {
    const client = createGeminiClient({ GEMINI_API_KEY: FAKE_KEY, GEMINI_MODEL: "fake-model" });
    assert.equal(client.model, "fake-model");
    assert.ok(!inspect(client, { depth: Infinity, showHidden: true }).includes(FAKE_KEY));
    assert.ok(!JSON.stringify(client).includes(FAKE_KEY));
  });
});

describe("generateText", () => {
  it("returns text, model, latency and token usage", async () => {
    const client = fakeClient(async () => textResponse("pong"));
    const result = await generateText("ping", { client, systemInstruction: "Be brief." });

    assert.equal(result.text, "pong");
    assert.equal(result.requestedModel, "fake-model");
    assert.equal(result.responseModel, "fake-model-001");
    assert.equal(result.finishReason, FinishReason.STOP);
    assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0);
    assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 5, thinkingTokens: 3, totalTokens: 20 });

    const [call] = client.calls;
    assert.equal(call.model, "fake-model");
    assert.equal(call.contents, "ping");
    assert.equal(call.config?.systemInstruction, "Be brief.");
    assert.ok(call.config?.abortSignal instanceof AbortSignal);
  });

  it("returns null usage and null responseModel when the provider omits them", async () => {
    const client = fakeClient(async () =>
      makeResponse({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] }),
    );
    const result = await generateText("hi", { client });
    assert.equal(result.requestedModel, "fake-model");
    assert.equal(result.responseModel, null, "must not fall back to the requested model");
    assert.deepEqual(result.usage, { inputTokens: null, outputTokens: null, thinkingTokens: null, totalTokens: null });
  });

  it("rejects an empty prompt before calling the provider", async () => {
    const client = fakeClient(async () => textResponse("unused"));
    await assert.rejects(generateText("   ", { client }), TypeError);
    assert.equal(client.calls.length, 0);
  });

  it("treats a response with no text as invalid, with the reason", async () => {
    const empty = fakeClient(async () =>
      makeResponse({ candidates: [{ content: { role: "model", parts: [] }, finishReason: FinishReason.SAFETY }] }),
    );
    const e1 = await rejectsWith(generateText("hi", { client: empty }), "invalid_response");
    assert.match(e1.message, /SAFETY/);

    const blocked = fakeClient(async () =>
      makeResponse({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" as never } }),
    );
    const e2 = await rejectsWith(generateText("hi", { client: blocked }), "invalid_response");
    assert.match(e2.message, /prompt blocked: PROHIBITED_CONTENT/);
  });
});

describe("timeouts", () => {
  it("aborts a slow request and reports a retryable timeout", async () => {
    let seenSignal: AbortSignal | undefined;
    const slow = fakeClient(
      (params) =>
        new Promise((_, reject) => {
          seenSignal = params.config?.abortSignal;
          seenSignal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const started = Date.now();
    const error = await rejectsWith(generateText("hi", { client: slow, timeoutMs: 25 }), "timeout");
    assert.ok(Date.now() - started < 1000, "timeout should fire promptly");
    assert.equal(error.retryable, true);
    assert.equal(seenSignal?.aborted, true, "the underlying request should be aborted");
  });

  it("still times out if the request ignores the abort signal", async () => {
    const stubborn = fakeClient(() => new Promise(() => {}));
    await rejectsWith(generateText("hi", { client: stubborn, timeoutMs: 25 }), "timeout");
  });
});

describe("provider error mapping", () => {
  const rateLimitBody = JSON.stringify({
    error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ retryDelay: "17s" }] },
  });

  const cases: Array<[string, unknown, GeminiError["code"], boolean]> = [
    ["429 rate limit", new ApiError({ status: 429, message: rateLimitBody }), "rate_limited", true],
    ["401 unauthorized", new ApiError({ status: 401, message: "Unauthorized" }), "auth_failed", false],
    ["403 forbidden", new ApiError({ status: 403, message: "Permission denied" }), "auth_failed", false],
    ["400 invalid key", new ApiError({ status: 400, message: "API key not valid. API_KEY_INVALID" }), "auth_failed", false],
    ["404 unknown model", new ApiError({ status: 404, message: "models/nope is not found" }), "model_unavailable", false],
    ["400 bad request", new ApiError({ status: 400, message: "Invalid argument" }), "provider_error", false],
    ["500 server error", new ApiError({ status: 500, message: "Internal error" }), "provider_error", true],
    ["503 overloaded", new ApiError({ status: 503, message: "The model is overloaded" }), "provider_error", true],
    ["network failure", new TypeError("fetch failed"), "provider_error", true],
  ];

  for (const [name, thrown, code, retryable] of cases) {
    it(`maps ${name} to ${code} (retryable: ${retryable})`, async () => {
      const error = await rejectsWith(generateText("hi", { client: failingClient(thrown) }), code);
      assert.equal(error.retryable, retryable);
    });
  }

  it("passes through the server's suggested retry delay", async () => {
    const error = await rejectsWith(
      generateText("hi", { client: failingClient(new ApiError({ status: 429, message: rateLimitBody })) }),
      "rate_limited",
    );
    assert.equal(error.retryAfterSeconds, 17);
  });

  it("redacts API keys from provider error messages", async () => {
    const leaky = new ApiError({
      status: 400,
      message: `Bad request for https://example.test/v1?key=${FAKE_KEY}&alt=json (key ${FAKE_KEY})`,
    });
    const error = await rejectsWith(generateText("hi", { client: failingClient(leaky) }), "provider_error");
    assert.ok(!error.message.includes(FAKE_KEY), error.message);
    assert.match(error.message, /\[REDACTED\]/);
  });
});

describe("generateStructured (demo schema unrelated to scoring)", () => {
  const PaletteSchema = z.object({
    colors: z
      .array(z.object({ name: z.string().min(1), hex: z.string().regex(/^#[0-9A-Fa-f]{6}$/) }))
      .length(3),
  });
  const validJson = JSON.stringify({
    colors: [
      { name: "red", hex: "#FF0000" },
      { name: "yellow", hex: "#FFFF00" },
      { name: "blue", hex: "#0000FF" },
    ],
  });

  it("requests JSON with the schema and returns validated, typed data", async () => {
    const client = fakeClient(async () => textResponse(validJson));
    const result = await generateStructured("List the three primary colors.", PaletteSchema, { client });

    assert.equal(result.data.colors[2].hex, "#0000FF");
    assert.equal(result.usage.totalTokens, 20);

    const config = client.calls[0].config;
    assert.equal(config?.responseMimeType, "application/json");
    const schema = config?.responseJsonSchema as Record<string, unknown>;
    assert.equal(schema.type, "object");
    assert.ok(!("$schema" in schema), "meta field should be stripped");
  });

  it("rejects malformed JSON", async () => {
    const client = fakeClient(async () => textResponse("Sure! Here are the colors: red, yellow, blue"));
    await rejectsWith(generateStructured("x", PaletteSchema, { client }), "invalid_response");
  });

  it("reports truncation when the output was cut off", async () => {
    const client = fakeClient(async () => textResponse('{"colors": [{"name": "red"', FinishReason.MAX_TOKENS));
    const error = await rejectsWith(generateStructured("x", PaletteSchema, { client }), "invalid_response");
    assert.match(error.message, /MAX_TOKENS/);
  });

  it("rejects JSON that does not match the schema, naming the field", async () => {
    const wrong = JSON.stringify({ colors: [{ name: "red", hex: "red" }] });
    const client = fakeClient(async () => textResponse(wrong));
    const error = await rejectsWith(generateStructured("x", PaletteSchema, { client }), "invalid_response");
    assert.match(error.message, /colors/);
  });
});

describe("checkModelSupport", () => {
  it("accepts a model that supports generateContent", async () => {
    const info = await checkModelSupport({ client: fakeClient(async () => textResponse("unused")) });
    assert.equal(info.name, "models/fake-model");
  });

  it("rejects a model without generateContent", async () => {
    const client = fakeClient(async () => textResponse("unused"), {
      name: "models/embedder",
      supportedActions: ["embedContent"],
    });
    const error = await rejectsWith(checkModelSupport({ client }), "model_unavailable");
    assert.match(error.message, /embedContent/);
  });

  it("aborts a slow model lookup on timeout", async () => {
    let seenSignal: AbortSignal | undefined;
    const client: GeminiClient = {
      ...fakeClient(async () => textResponse("unused")),
      getModel: (_name, signal) => {
        seenSignal = signal;
        return new Promise(() => {});
      },
    };
    await rejectsWith(checkModelSupport({ client, timeoutMs: 25 }), "timeout");
    assert.equal(seenSignal?.aborted, true);
  });

  it("maps an unknown model (404) to model_unavailable", async () => {
    const client: GeminiClient = {
      ...fakeClient(async () => textResponse("unused")),
      getModel: () => Promise.reject(new ApiError({ status: 404, message: "not found" })),
    };
    await rejectsWith(checkModelSupport({ client }), "model_unavailable");
  });
});
