const EVAL_PROVIDERS = ["OPEN_AI", "CLAUDE", "GEMINI", "AZURE_OPENAI"] as const;

export type EvalProvider = (typeof EVAL_PROVIDERS)[number];

export type EvalConfig = {
  provider: EvalProvider;
  endpoint: string;
  model: string;
  apiKey: string;
};

export const EVAL_LIMITS = Object.freeze({
  maxRequests: 8,
  maxReportedTokens: 120_000,
  timeoutMs: 180_000,
  maxRequestBytes: 512 * 1024,
});

export function readEvalConfig(
  env: Record<string, string | undefined>
): EvalConfig {
  if (env.BYTEBASE_AGENT_EVAL_ENABLED !== "1") {
    throw new Error("Agent eval requires explicit opt-in");
  }

  const provider = EVAL_PROVIDERS.find(
    (value) => value === env.BYTEBASE_AGENT_EVAL_PROVIDER
  );
  if (!provider) {
    throw new Error("Invalid eval provider");
  }

  const endpoint = env.BYTEBASE_AGENT_EVAL_ENDPOINT;
  if (!endpoint || !isSafeEndpoint(endpoint)) {
    throw new Error("Invalid eval endpoint");
  }

  const apiKey = env.BYTEBASE_AGENT_EVAL_API_KEY;
  if (!apiKey || /\s/.test(apiKey)) {
    throw new Error("Invalid eval API key");
  }

  const model = env.BYTEBASE_AGENT_EVAL_MODEL;
  if (
    !model ||
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(model) ||
    /^(?:sk[-_]|AIza|Bearer|eyJ)/i.test(model) ||
    model.includes(apiKey)
  ) {
    throw new Error("Invalid eval model");
  }

  return { provider, endpoint, model, apiKey };
}

function isSafeEndpoint(endpoint: string): boolean {
  if (/[\s?#]/.test(endpoint)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.username || url.password) {
    return false;
  }
  if (url.protocol === "https:") {
    return true;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/.test(url.hostname))
  );
}
