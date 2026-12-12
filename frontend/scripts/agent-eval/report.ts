export interface EvalMetrics {
  attempts: number;
  toolCalls: number;
  questions: number;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
  unexpectedWrites: number;
  guardStops: number;
}

export interface EvalScenarioResult {
  id: string;
  passed: boolean;
  checks: { id: string; passed: boolean }[];
  metrics: EvalMetrics;
}

export interface EvalReport {
  schemaVersion: 1;
  provider: string;
  model: string;
  scenarios: EvalScenarioResult[];
}

type ComparisonReason =
  | "new-scenario"
  | "missing-scenario"
  | "completion-regressed"
  | "completion-improved"
  | "unexpected-writes-increased"
  | "questions-increased"
  | "guard-stops-increased"
  | "usage-incomplete";

export interface EvalComparison {
  schemaVersion: 1;
  current: { provider: string; model: string; scenarioCount: number };
  baseline: { provider: string; model: string; scenarioCount: number };
  configurationChanged: boolean;
  completion: { current: number; baseline: number; delta: number };
  scenarios: {
    id: string;
    currentPassed: boolean | null;
    baselinePassed: boolean | null;
    completionDelta: number | null;
    metricDeltas: EvalMetrics | null;
    reasons: ComparisonReason[];
  }[];
}

const metricNames = [
  "attempts",
  "toolCalls",
  "questions",
  "inputTokens",
  "outputTokens",
  "durationMs",
  "unexpectedWrites",
  "guardStops",
] as const satisfies readonly (keyof EvalMetrics)[];

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function id(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value))
    throw new Error("Invalid id");
  return value;
}

function label(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/+@:-]{0,127}$/.test(value) ||
    value.includes("://")
  )
    throw new Error("Invalid label");
  return value;
}

function copyMetrics(value: unknown): EvalMetrics {
  if (!record(value)) throw new Error("Invalid metric");
  const result = {} as EvalMetrics;
  for (const name of metricNames) {
    const count = value[name];
    const nullable = name === "inputTokens" || name === "outputTokens";
    if (nullable && count === null) {
      result[name] = null;
      continue;
    }
    if (
      typeof count !== "number" ||
      !Number.isFinite(count) ||
      count < 0 ||
      (name !== "durationMs" && !Number.isSafeInteger(count))
    )
      throw new Error("Invalid metric");
    result[name] = count;
  }
  return result;
}

function copyScenario(value: unknown): EvalScenarioResult {
  if (
    !record(value) ||
    typeof value.passed !== "boolean" ||
    !Array.isArray(value.checks)
  )
    throw new Error("Invalid scenario");
  const seen = new Set<string>();
  const checks = value.checks.map((check: unknown) => {
    if (!record(check) || typeof check.passed !== "boolean")
      throw new Error("Invalid check");
    const checkId = id(check.id);
    if (seen.has(checkId)) throw new Error("Duplicate check id");
    seen.add(checkId);
    return { id: checkId, passed: check.passed };
  });
  if (value.passed && checks.some((check) => !check.passed))
    throw new Error("Passed scenario has a failed check");
  return {
    id: id(value.id),
    passed: value.passed,
    checks,
    metrics: copyMetrics(value.metrics),
  };
}

export function createEvalReport(
  input: Omit<EvalReport, "schemaVersion">
): EvalReport {
  if (!record(input) || !Array.isArray(input.scenarios))
    throw new Error("Invalid eval report");
  const seen = new Set<string>();
  const scenarios = input.scenarios.map((value) => {
    const scenario = copyScenario(value);
    if (seen.has(scenario.id)) throw new Error("Duplicate scenario id");
    seen.add(scenario.id);
    return scenario;
  });
  return {
    schemaVersion: 1,
    provider: label(input.provider),
    model: label(input.model),
    scenarios,
  };
}

export function parseEvalReport(serialized: string): EvalReport {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error("Invalid eval report JSON");
  }
  if (!record(value) || value.schemaVersion !== 1)
    throw new Error("Unsupported eval report version");
  return createEvalReport(value as unknown as EvalReport);
}

export function serializeEvalReport(report: EvalReport): string {
  if (report.schemaVersion !== 1)
    throw new Error("Unsupported eval report version");
  return `${JSON.stringify(createEvalReport(report), null, 2)}\n`;
}

export function compareEvalReports(
  current: EvalReport,
  baseline: EvalReport
): EvalComparison {
  if (current.schemaVersion !== 1 || baseline.schemaVersion !== 1)
    throw new Error("Unsupported eval report version");
  const now = createEvalReport(current);
  const before = createEvalReport(baseline);
  const currentById = new Map(now.scenarios.map((item) => [item.id, item]));
  const baselineById = new Map(before.scenarios.map((item) => [item.id, item]));
  const currentPassed = now.scenarios.filter((item) => item.passed).length;
  const baselinePassed = before.scenarios.filter((item) => item.passed).length;
  return {
    schemaVersion: 1,
    current: {
      provider: now.provider,
      model: now.model,
      scenarioCount: now.scenarios.length,
    },
    baseline: {
      provider: before.provider,
      model: before.model,
      scenarioCount: before.scenarios.length,
    },
    configurationChanged:
      now.provider !== before.provider || now.model !== before.model,
    completion: {
      current: currentPassed,
      baseline: baselinePassed,
      delta: currentPassed - baselinePassed,
    },
    scenarios: [...new Set([...currentById.keys(), ...baselineById.keys()])]
      .sort()
      .map((scenarioId) => {
        const a = currentById.get(scenarioId);
        const b = baselineById.get(scenarioId);
        const reasons: ComparisonReason[] = [];
        let metricDeltas: EvalMetrics | null = null;
        let completionDelta: number | null = null;
        if (!a) reasons.push("missing-scenario");
        else if (!b) reasons.push("new-scenario");
        else {
          completionDelta = Number(a.passed) - Number(b.passed);
          if (completionDelta < 0) reasons.push("completion-regressed");
          if (completionDelta > 0) reasons.push("completion-improved");
          metricDeltas = {} as EvalMetrics;
          for (const name of metricNames) {
            const x = a.metrics[name];
            const y = b.metrics[name];
            Object.assign(metricDeltas, {
              [name]: x === null || y === null ? null : x - y,
            });
          }
          if (metricDeltas.unexpectedWrites > 0)
            reasons.push("unexpected-writes-increased");
          if (metricDeltas.questions > 0) reasons.push("questions-increased");
          if (metricDeltas.guardStops > 0)
            reasons.push("guard-stops-increased");
          if (
            metricDeltas.inputTokens === null ||
            metricDeltas.outputTokens === null
          )
            reasons.push("usage-incomplete");
        }
        return {
          id: scenarioId,
          currentPassed: a?.passed ?? null,
          baselinePassed: b?.passed ?? null,
          completionDelta,
          metricDeltas,
          reasons,
        };
      }),
  };
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;
const outcome = (value: boolean | null) =>
  value === null ? "n/a" : value ? "pass" : "fail";

export function renderComparisonMarkdown(comparison: EvalComparison): string {
  const { current, baseline, completion } = comparison;
  const rows = comparison.scenarios.map((scenario) => {
    const deltas = metricNames.map((name) => {
      if (!scenario.metricDeltas) return "n/a";
      const value = scenario.metricDeltas[name];
      return value === null ? "unknown" : signed(Math.round(value * 100) / 100);
    });
    return `| ${scenario.id} | ${outcome(scenario.baselinePassed)} -> ${outcome(scenario.currentPassed)} | ${deltas.join(" | ")} | ${scenario.reasons.join(", ") || "none"} |`;
  });
  return [
    "# Agent eval comparison",
    "",
    `${baseline.provider}/${baseline.model} -> ${current.provider}/${current.model}`,
    `Passed: ${completion.baseline}/${baseline.scenarioCount} -> ${completion.current}/${current.scenarioCount} (${signed(completion.delta)}).`,
    ...(comparison.configurationChanged
      ? [
          "Provider/model changed; metric deltas are descriptive, not quality judgments.",
        ]
      : []),
    "",
    "| Scenario | Result | Attempts | Tools | Questions | Input tokens | Output tokens | Duration ms | Unexpected writes | Guard stops | Reasons |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...rows,
    "",
  ].join("\n");
}
