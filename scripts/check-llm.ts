/**
 * Provider layer checks: Ollama provider, provider selection, and proof that every
 * provider gets the same prompt and the same validation. Fake fetch only.
 * Run: npm run check:llm
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGeminiProvider } from "@/lib/ai/gemini";
import { createEvaluateHandler } from "@/lib/api/evaluate-handler";
import { runBenchmark } from "@/lib/benchmark/run";
import { loadConversations } from "@/lib/conversations";
import { evaluateConversation } from "@/lib/evaluation/evaluate";
import { loadGoldenDataset } from "@/lib/golden";
import { createOllamaProvider, getOllamaConfig, OLLAMA_DEFAULT_BASE_URL } from "@/lib/llm/ollama";
import { createProviderFromEnv } from "@/lib/llm/provider";
import { fakeClient, installNetworkGuard, rejectsWith, textResponse } from "./helpers/fake-gemini";

installNetworkGuard();

const conversations = loadConversations();
const conv006 = conversations.find((c) => c.id === "conv_006")!;
const OLLAMA_ENV = { OLLAMA_MODEL: "llama3.1:8b" };

interface Call {
  url: string;
  body: {
    model: string;
    stream: boolean;
    format: Record<string, unknown>;
    messages: Array<{ role: string; content: string }>;
    options: { num_ctx: number };
  };
}

/** A fake fetch that records requests and answers with `reply`. */
function fakeFetch(reply: (call: Call, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init!.body)) };
    calls.push(call);
    return reply(call, init!);
  }) as typeof fetch;
  return { impl, calls };
}

const ollamaReply = (content: string, extra: Record<string, unknown> = {}) =>
  Response.json({ model: "llama3.1:8b", message: { role: "assistant", content }, done_reason: "stop", prompt_eval_count: 3400, eval_count: 250, ...extra });

const judgeJson = (findings: Array<{ policyId: string; messageIds: string[] }>, score = 30) => {
  const criterion = { rationale: "x", score };
  return JSON.stringify({
    findings: findings.map((f) => ({ ...f, explanation: "x" })),
    criteria: { empathy: criterion, communication: criterion, policyAdherence: criterion, problemResolution: criterion },
    summary: "x",
    coaching: ["x"],
  });
};

const REQUEST = { systemInstruction: "rules", prompt: "conversation", jsonSchema: { type: "object" }, timeoutMs: 5_000 };

describe("Ollama configuration", () => {
  it("requires OLLAMA_MODEL and names the variable, not values", async () => {
    await rejectsWith(Promise.resolve().then(() => getOllamaConfig({})), "missing_credentials");
    assert.throws(() => getOllamaConfig({}), /OLLAMA_MODEL/);
  });

  it("defaults to the local server and a 16k context window", () => {
    assert.deepEqual(getOllamaConfig(OLLAMA_ENV), { model: "llama3.1:8b", baseUrl: OLLAMA_DEFAULT_BASE_URL, numCtx: 16_384 });
    assert.equal(getOllamaConfig({ ...OLLAMA_ENV, OLLAMA_BASE_URL: "http://gpu-box:11434/" }).baseUrl, "http://gpu-box:11434");
  });

  it("rejects a non-HTTP base URL and a context window too small for the prompt", () => {
    assert.throws(() => getOllamaConfig({ ...OLLAMA_ENV, OLLAMA_BASE_URL: "file:///etc/passwd" }), /OLLAMA_BASE_URL/);
    assert.throws(() => getOllamaConfig({ ...OLLAMA_ENV, OLLAMA_NUM_CTX: "2048" }), /OLLAMA_NUM_CTX/);
  });
});

describe("Ollama provider", () => {
  it("sends one non-streaming chat request with the schema, both roles and num_ctx", async () => {
    const fetch = fakeFetch(() => ollamaReply('{"ok":true}'));
    const result = await createOllamaProvider(OLLAMA_ENV, fetch.impl).generateJson(REQUEST);
    assert.equal(fetch.calls.length, 1);
    const [call] = fetch.calls;
    assert.equal(call.url, "http://127.0.0.1:11434/api/chat");
    assert.equal(call.body.model, "llama3.1:8b");
    assert.equal(call.body.stream, false);
    assert.deepEqual(call.body.format, { type: "object" });
    assert.deepEqual(call.body.messages, [
      { role: "system", content: "rules" },
      { role: "user", content: "conversation" },
    ]);
    assert.equal(call.body.options.num_ctx, 16_384);
    assert.equal(result.text, '{"ok":true}');
    assert.equal(result.responseModel, "llama3.1:8b");
    assert.equal(result.finishReason, "stop");
    assert.deepEqual(result.usage, { inputTokens: 3400, outputTokens: 250, thinkingTokens: null, totalTokens: 3650 });
  });

  it("reports an unreachable server without leaking credentials in the URL", async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const provider = createOllamaProvider({ ...OLLAMA_ENV, OLLAMA_BASE_URL: "http://user:s3cret@gpu-box:11434" }, fetch.impl);
    const error = await rejectsWith(provider.generateJson(REQUEST), "model_unavailable");
    assert.match(error.message, /not reachable at http:\/\/gpu-box:11434/);
    assert.doesNotMatch(error.message, /s3cret|user/);
  });

  it("maps HTTP errors", async () => {
    const respond = (status: number) =>
      createOllamaProvider(OLLAMA_ENV, fakeFetch(() => Response.json({ error: "boom" }, { status })).impl).generateJson(REQUEST);
    assert.match((await rejectsWith(respond(404), "model_unavailable")).message, /ollama pull llama3\.1:8b/);
    assert.equal((await rejectsWith(respond(500), "provider_error")).retryable, true);
    assert.equal((await rejectsWith(respond(400), "provider_error")).retryable, false);
  });

  it("times out by aborting the request", async () => {
    const fetch = fakeFetch(
      (_, init) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    );
    const error = await rejectsWith(
      createOllamaProvider(OLLAMA_ENV, fetch.impl).generateJson({ ...REQUEST, timeoutMs: 20 }),
      "timeout",
    );
    assert.equal(error.retryable, true);
  });

  it("rejects empty content", async () => {
    const fetch = fakeFetch(() => ollamaReply("  "));
    await rejectsWith(createOllamaProvider(OLLAMA_ENV, fetch.impl).generateJson(REQUEST), "invalid_response");
  });

  it("refuses a reply that used the whole context window (silent truncation)", async () => {
    const fetch = fakeFetch(() => ollamaReply("{}", { prompt_eval_count: 16_384 }));
    const error = await rejectsWith(createOllamaProvider(OLLAMA_ENV, fetch.impl).generateJson(REQUEST), "invalid_response");
    assert.match(error.message, /truncated/);
  });

  it("refuses an oversized prompt before sending anything", async () => {
    const fetch = fakeFetch(() => ollamaReply("{}"));
    const big = { ...REQUEST, prompt: "x".repeat(16_384 * 3 + 10) };
    await rejectsWith(createOllamaProvider(OLLAMA_ENV, fetch.impl).generateJson(big), "invalid_response");
    assert.equal(fetch.calls.length, 0);
  });
});

describe("provider selection", () => {
  const GEMINI_ENV = { GEMINI_API_KEY: "test-key-not-real", GEMINI_MODEL: "gemini-test" };

  it("defaults to Gemini", () => {
    const provider = createProviderFromEnv(GEMINI_ENV);
    assert.deepEqual([provider.id, provider.model], ["gemini", "gemini-test"]);
  });

  it("selects Ollama with LLM_PROVIDER, and honours an explicit override", () => {
    assert.equal(createProviderFromEnv({ ...OLLAMA_ENV, LLM_PROVIDER: "ollama" }).id, "ollama");
    const overridden = createProviderFromEnv(GEMINI_ENV, { provider: "ollama", model: "qwen2.5:7b" });
    assert.deepEqual([overridden.id, overridden.model], ["ollama", "qwen2.5:7b"]);
  });

  it("rejects an unknown provider and missing configuration", async () => {
    await rejectsWith(Promise.resolve().then(() => createProviderFromEnv({ LLM_PROVIDER: "gpt" })), "missing_credentials");
    await rejectsWith(Promise.resolve().then(() => createProviderFromEnv({ LLM_PROVIDER: "ollama" })), "missing_credentials");
    await rejectsWith(Promise.resolve().then(() => createProviderFromEnv({})), "missing_credentials");
  });
});

describe("same prompt, same rules for every provider", () => {
  it("sends Gemini and Ollama an identical system instruction, prompt and schema", async () => {
    const reply = judgeJson([{ policyId: "POL-SEC-001", messageIds: ["msg_006_02"] }]);
    const gemini = fakeClient(async () => textResponse(reply));
    const ollama = fakeFetch(() => ollamaReply(reply));

    const viaGemini = await evaluateConversation(conv006, { provider: createGeminiProvider(gemini) });
    const viaOllama = await evaluateConversation(conv006, { provider: createOllamaProvider(OLLAMA_ENV, ollama.impl) });

    const g = gemini.calls[0];
    const o = ollama.calls[0].body;
    assert.equal(o.messages[0].content, g.config!.systemInstruction);
    assert.equal(o.messages[1].content, g.contents);
    assert.deepEqual(o.format, g.config!.responseJsonSchema);

    // Same judgement in, same deterministic outcome out; only metadata differs.
    assert.deepEqual(
      { ...viaOllama, metadata: undefined },
      { ...viaGemini, metadata: undefined },
    );
    assert.equal(viaOllama.metadata.provider, "ollama");
    assert.equal(viaGemini.metadata.provider, "gemini");
    assert.equal(viaOllama.verdict, "fail"); // severity comes from the knowledge base
    assert.equal(viaOllama.violations[0].severity, "critical");
  });

  it("validates Ollama output with the same schema: malformed or fabricated references are rejected", async () => {
    const evaluateWith = (content: string) =>
      evaluateConversation(conv006, { provider: createOllamaProvider(OLLAMA_ENV, fakeFetch(() => ollamaReply(content)).impl) });
    await rejectsWith(evaluateWith("not json"), "invalid_response");
    await rejectsWith(evaluateWith(judgeJson([{ policyId: "POL-XYZ-999", messageIds: ["msg_006_02"] }])), "invalid_response");
    await rejectsWith(evaluateWith(judgeJson([{ policyId: "POL-SEC-001", messageIds: ["msg_001_02"] }])), "invalid_response");
  });

  it("maps Ollama failures to the same safe API responses", async () => {
    const post = (provider: ReturnType<typeof createOllamaProvider>) =>
      createEvaluateHandler({ provider })(
        new Request("http://test/api/evaluate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: "sample", conversationId: "conv_006" }),
        }),
      );
    const down = await post(createOllamaProvider(OLLAMA_ENV, fakeFetch(() => { throw new TypeError("fetch failed"); }).impl));
    assert.equal(down.status, 503);
    assert.equal((await down.json()).error.code, "not_configured");

    const garbage = await post(createOllamaProvider(OLLAMA_ENV, fakeFetch(() => ollamaReply("not json")).impl));
    assert.equal(garbage.status, 502);
    assert.equal((await garbage.json()).error.code, "invalid_ai_response");
  });

  it("benchmarks an Ollama model with the same runner and records the provider", async () => {
    const golden = loadGoldenDataset();
    const fetch = fakeFetch((call) => {
      const id = call.body.messages[1].content.match(/msg_(\d{3})_\d{2}/)![1];
      const c = golden.cases.find((x) => x.conversationId === `conv_${id}`)!;
      const findings = c.requiredViolations.map((v) => ({ policyId: v.policyId, messageIds: v.evidenceMessageIds }));
      return ollamaReply(judgeJson(findings, c.expectedVerdicts.includes("pass") ? 95 : 30));
    });
    const report = await runBenchmark({ provider: createOllamaProvider(OLLAMA_ENV, fetch.impl) });
    assert.equal(fetch.calls.length, golden.cases.length);
    assert.equal(report.provider, "ollama");
    assert.equal(report.requestedModel, "llama3.1:8b");
    assert.equal(report.provisional.verdict.accuracy, 1);
    assert.equal(report.provisional.tokens.thinking, 0); // not reported by Ollama: counted as 0, total still reported
    assert.equal(report.provisional.tokens.unreported, 0);
  });
});
