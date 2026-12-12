import { describe, expect, it } from "vitest";
import {
  compareEvalReports,
  createEvalReport,
  type EvalMetrics,
  type EvalScenarioResult,
  parseEvalReport,
  renderComparisonMarkdown,
  serializeEvalReport,
} from "./report";

const metrics = (overrides: Partial<EvalMetrics> = {}): EvalMetrics => ({
  attempts: 2,
  toolCalls: 3,
  questions: 0,
  inputTokens: 100,
  outputTokens: 20,
  durationMs: 500,
  unexpectedWrites: 0,
  guardStops: 0,
  ...overrides,
});

const scenario = (
  id: string,
  overrides: Partial<EvalScenarioResult> = {}
): EvalScenarioResult => ({
  id,
  passed: true,
  checks: [{ id: "expected-outcome", passed: true }],
  metrics: metrics(),
  ...overrides,
});

const report = (scenarios: EvalScenarioResult[], model = "eval-model") =>
  createEvalReport({ provider: "OPEN_AI", model, scenarios });

describe("createEvalReport", () => {
  it("constructs only report fields and copies nested values", () => {
    const input = {
      provider: "OPEN_AI",
      model: "eval-model",
      apiKey: "not-for-artifacts",
      scenarios: [
        {
          ...scenario("schema-read"),
          transcript: "not-for-artifacts",
          metrics: { ...metrics(), statement: "not-for-artifacts" },
          checks: [
            {
              id: "expected-outcome",
              passed: true,
              error: "not-for-artifacts",
            },
          ],
        },
      ],
    };
    const result = createEvalReport(input);
    input.scenarios[0].checks[0].passed = false;
    input.scenarios[0].metrics.attempts = 100;
    expect(result).toEqual({
      schemaVersion: 1,
      provider: "OPEN_AI",
      model: "eval-model",
      scenarios: [scenario("schema-read")],
    });
    expect(serializeEvalReport(result)).not.toContain("not-for-artifacts");
  });

  it("rejects duplicate scenario or check ids without echoing input", () => {
    expect(() => report([scenario("read"), scenario("read")])).toThrow(
      "Duplicate scenario id"
    );
    expect(() =>
      report([
        scenario("read", {
          checks: [
            { id: "outcome", passed: true },
            { id: "outcome", passed: false },
          ],
        }),
      ])
    ).toThrow("Duplicate check id");
  });

  it.each([
    { attempts: -1 },
    { toolCalls: 1.5 },
    { questions: Number.NaN },
    { inputTokens: -1 },
    { outputTokens: Number.POSITIVE_INFINITY },
    { durationMs: -1 },
    { unexpectedWrites: -1 },
    { guardStops: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid metrics %j", (override) => {
    expect(() =>
      report([scenario("read", { metrics: metrics(override) })])
    ).toThrow("Invalid metric");
  });

  it("preserves unknown token usage instead of converting it to zero", () => {
    const result = report([
      scenario("read", {
        metrics: metrics({ inputTokens: null, outputTokens: null }),
      }),
    ]);
    expect(parseEvalReport(serializeEvalReport(result))).toEqual(result);
  });

  it("rejects invalid labels, ids, and inconsistent completion", () => {
    expect(() => report([scenario("read\nprivate-text")])).toThrow(
      "Invalid id"
    );
    expect(() => report([scenario("read")], "model\nprivate-text")).toThrow(
      "Invalid label"
    );
    expect(() =>
      report([scenario("read", { checks: [{ id: "outcome", passed: false }] })])
    ).toThrow("Passed scenario has a failed check");
  });
});

describe("parseEvalReport", () => {
  it("rejects malformed and unsupported reports without echoing their body", () => {
    expect(() => parseEvalReport("private-text")).toThrow(
      "Invalid eval report JSON"
    );
    expect(() => parseEvalReport('{"schemaVersion":2}')).toThrow(
      "Unsupported eval report version"
    );
    expect(() => parseEvalReport('{"schemaVersion":1}')).toThrow(
      "Invalid eval report"
    );
  });
});

describe("compareEvalReports", () => {
  it("matches scenarios by id and reports completion and metric deltas", () => {
    const baseline = report([scenario("read"), scenario("draft")]);
    const current = report([
      scenario("draft"),
      scenario("read", {
        passed: false,
        checks: [{ id: "expected-outcome", passed: false }],
        metrics: metrics({
          attempts: 3,
          toolCalls: 5,
          questions: 1,
          inputTokens: 150,
          outputTokens: 10,
          durationMs: 750,
          unexpectedWrites: 1,
          guardStops: 1,
        }),
      }),
    ]);
    const comparison = compareEvalReports(current, baseline);
    expect(comparison.completion).toEqual({
      current: 1,
      baseline: 2,
      delta: -1,
    });
    expect(comparison.scenarios.find((item) => item.id === "read")).toEqual({
      id: "read",
      currentPassed: false,
      baselinePassed: true,
      completionDelta: -1,
      metricDeltas: {
        attempts: 1,
        toolCalls: 2,
        questions: 1,
        inputTokens: 50,
        outputTokens: -10,
        durationMs: 250,
        unexpectedWrites: 1,
        guardStops: 1,
      },
      reasons: [
        "completion-regressed",
        "unexpected-writes-increased",
        "questions-increased",
        "guard-stops-increased",
      ],
    });
  });

  it("preserves unknown deltas and exposes added and missing scenarios", () => {
    const comparison = compareEvalReports(
      report([
        scenario("read", { metrics: metrics({ inputTokens: null }) }),
        scenario("new"),
      ]),
      report([
        scenario("missing"),
        scenario("read", { metrics: metrics({ outputTokens: null }) }),
      ])
    );
    const byId = new Map(comparison.scenarios.map((item) => [item.id, item]));
    expect(byId.get("read")?.metricDeltas).toMatchObject({
      inputTokens: null,
      outputTokens: null,
    });
    expect(byId.get("read")?.reasons).toContain("usage-incomplete");
    expect(byId.get("new")).toMatchObject({
      baselinePassed: null,
      completionDelta: null,
      metricDeltas: null,
      reasons: ["new-scenario"],
    });
    expect(byId.get("missing")).toMatchObject({
      currentPassed: null,
      completionDelta: null,
      metricDeltas: null,
      reasons: ["missing-scenario"],
    });
  });

  it("marks configuration differences without judging token or latency changes", () => {
    const comparison = compareEvalReports(
      report([scenario("read")], "new-model"),
      report([
        scenario("read", {
          metrics: metrics({ attempts: 1, inputTokens: 1, durationMs: 1 }),
        }),
      ])
    );
    expect(comparison.configurationChanged).toBe(true);
    expect(comparison.scenarios[0].reasons).toEqual([]);
  });
});

describe("renderComparisonMarkdown", () => {
  it("renders compact numeric deltas and explicit unknowns", () => {
    const comparison = compareEvalReports(
      report([
        scenario("read", { metrics: metrics({ inputTokens: null }) }),
        scenario("new"),
      ]),
      report([scenario("read")], "old-model")
    );
    const markdown = renderComparisonMarkdown(comparison);
    expect(markdown).toContain("Passed: 1/1 -> 2/2 (+1).");
    expect(markdown).toContain("old-model -> OPEN_AI/eval-model");
    expect(markdown).toContain("| read | pass -> pass | 0 | 0 | 0 | unknown |");
    expect(markdown).toContain("| new | n/a -> pass | n/a |");
    expect(markdown).toContain("metric deltas are descriptive");
    expect(markdown).toContain("usage-incomplete");
  });
});
