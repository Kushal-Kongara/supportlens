/**
 * Shared test helpers: a network guard and a fake Gemini client.
 * Used by mocked tests so no real (paid) API call can happen.
 */
import assert from "node:assert/strict";
import { after, before } from "node:test";
import {
  FinishReason,
  GenerateContentResponse,
  type GenerateContentParameters,
  type Model,
} from "@google/genai";
import type { GeminiClient } from "@/lib/ai/gemini";
import { LlmError } from "@/lib/llm/types";

/**
 * Replace global fetch with a function that throws for the whole test file, and
 * fail the run if anything tried to use the network.
 */
export function installNetworkGuard(): void {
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
}

export function makeResponse(fields: Partial<GenerateContentResponse>): GenerateContentResponse {
  return Object.assign(new GenerateContentResponse(), fields);
}

export function textResponse(text: string, finishReason = FinishReason.STOP): GenerateContentResponse {
  return makeResponse({
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }],
    modelVersion: "fake-model-001",
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 20 },
  });
}

export type FakeClient = GeminiClient & { calls: GenerateContentParameters[] };

export function fakeClient(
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

export const failingClient = (error: unknown) => fakeClient(() => Promise.reject(error));

/** Expect an LlmError (GeminiError is one) with the given code. */
export async function rejectsWith(promise: Promise<unknown>, code: LlmError["code"]): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof LlmError, `expected LlmError, got ${error}`);
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`expected rejection with code ${code}`);
}
