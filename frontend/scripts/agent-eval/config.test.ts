import { describe, expect, it } from "vitest";
import { readEvalConfig } from "./config";

const validEnv = (
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> => ({
  BYTEBASE_AGENT_EVAL_ENABLED: "1",
  BYTEBASE_AGENT_EVAL_PROVIDER: "OPEN_AI",
  BYTEBASE_AGENT_EVAL_ENDPOINT: "https://api.example.com/v1",
  BYTEBASE_AGENT_EVAL_MODEL: "eval-model",
  BYTEBASE_AGENT_EVAL_API_KEY: "private-eval-key",
  ...overrides,
});

describe("readEvalConfig", () => {
  it.each([undefined, "", "0", "true", "yes", " 1", "1\n"])(
    "requires exact opt-in before reading provider configuration",
    (enabled) => {
      expect(() =>
        readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_ENABLED: enabled }))
      ).toThrow("Agent eval requires explicit opt-in");
    }
  );

  it.each(["OPEN_AI", "CLAUDE", "GEMINI", "AZURE_OPENAI"])(
    "accepts supported provider %s and preserves the credential in memory",
    (provider) => {
      expect(
        readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_PROVIDER: provider }))
      ).toEqual({
        provider,
        endpoint: "https://api.example.com/v1",
        model: "eval-model",
        apiKey: "private-eval-key",
      });
    }
  );

  it.each([undefined, "", "PROVIDER_UNSPECIFIED", "AZURE_OPEN_AI", "open_ai"])(
    "rejects unknown or missing providers",
    (provider) => {
      expect(() =>
        readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_PROVIDER: provider }))
      ).toThrow("Invalid eval provider");
    }
  );

  it.each([
    "https://api.example.com/v1",
    "http://localhost:8080/v1",
    "http://127.0.0.1:8080/v1",
    "http://127.10.20.30:8080/v1",
    "http://[::1]:8080/v1",
  ])("accepts HTTPS or HTTP loopback endpoints", (endpoint) => {
    expect(
      readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_ENDPOINT: endpoint }))
        .endpoint
    ).toBe(endpoint);
  });

  it.each([
    undefined,
    "",
    "not-a-url",
    "ftp://localhost/v1",
    "http://api.example.com/v1",
    "http://192.168.1.1/v1",
    "http://localhost.example.com/v1",
    "https://private-eval-key@api.example.com/v1",
    "https://user:private-eval-key@api.example.com/v1",
    "https://api.example.com/v1?key=private-eval-key",
    "https://api.example.com/v1?",
    "https://api.example.com/v1#private-eval-key",
    "https://api.example.com/v1#",
    " https://api.example.com/v1",
    "https://api.example.com/\nv1",
  ])("rejects unsafe or malformed endpoints", (endpoint) => {
    expect(() =>
      readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_ENDPOINT: endpoint }))
    ).toThrow("Invalid eval endpoint");
  });

  it.each(["gpt-5.1", "vendor/model:preview_1", "a".repeat(120)])(
    "accepts short report-safe model labels",
    (model) => {
      expect(
        readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_MODEL: model })).model
      ).toBe(model);
    }
  );

  it.each([
    undefined,
    "",
    "a".repeat(121),
    "model\nprivate-eval-key",
    "model private-eval-key",
    "model\tlabel",
    "model@private-eval-key",
    "private-eval-key",
    "model/private-eval-key",
    "sk-live-credential",
    "sk_live_credential",
    "AIza-private-credential",
    "Bearer-credential",
    "eyJhbGciOiJIUzI1NiJ9.credential.signature",
  ])("rejects malformed or credential-like model labels", (model) => {
    expect(() =>
      readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_MODEL: model }))
    ).toThrow("Invalid eval model");
  });

  it.each([undefined, "", " ", "\t\n"])(
    "requires a nonblank API key",
    (apiKey) => {
      expect(() =>
        readEvalConfig(validEnv({ BYTEBASE_AGENT_EVAL_API_KEY: apiKey }))
      ).toThrow("Invalid eval API key");
    }
  );

  it("does not expose input values in validation errors or their causes", () => {
    for (const key of [
      "BYTEBASE_AGENT_EVAL_ENABLED",
      "BYTEBASE_AGENT_EVAL_PROVIDER",
      "BYTEBASE_AGENT_EVAL_ENDPOINT",
      "BYTEBASE_AGENT_EVAL_MODEL",
      "BYTEBASE_AGENT_EVAL_API_KEY",
    ]) {
      let caught: unknown;
      try {
        readEvalConfig(validEnv({ [key]: "private-eval-key\n" }));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(String(caught)).not.toContain("private-eval-key");
      expect((caught as Error).cause).toBeUndefined();
    }
  });
});
