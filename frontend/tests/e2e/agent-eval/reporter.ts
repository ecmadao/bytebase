import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";
import { readEvalConfig } from "../../../scripts/agent-eval/config";
import {
  compareEvalReports,
  createEvalReport,
  parseEvalReport,
  renderComparisonMarkdown,
  serializeEvalReport,
  type EvalScenarioResult,
} from "../../../scripts/agent-eval/report";
import { questionAllowance, scenarioIds } from "./scenarios";

export default class EvalReporter implements Reporter {
  private scenarios: EvalScenarioResult[] = [];
  private executed = false;

  printsToStdio() {
    return true;
  }

  onStepBegin(_test: TestCase, _result: TestResult, step: TestStep) {
    if (scenarioIds.some((id) => id === step.title))
      console.log(`Agent evaluation: ${step.title}`);
  }

  onTestEnd(_test: TestCase, result: TestResult) {
    this.executed = true;
    const attachment = result.attachments.find(
      (item) => item.name === "agent-eval-results"
    );
    if (attachment?.body)
      this.scenarios = JSON.parse(attachment.body.toString());
  }

  onError() {
    console.error(
      "Agent evaluation encountered a setup or infrastructure error."
    );
  }

  onEnd(result: FullResult) {
    if (!this.executed && result.status === "passed") return;
    const config = readEvalConfig(process.env);
    const scenarios = scenarioIds.map(
      (id) =>
        this.scenarios.find((scenario) => scenario.id === id) ?? {
          id,
          passed: false,
          checks: [{ id: "scenario-ran", passed: false }],
          metrics: {
            attempts: 0,
            toolCalls: 0,
            questions: 0,
            inputTokens: null,
            outputTokens: null,
            durationMs: 0,
            unexpectedWrites: 0,
            guardStops: 0,
          },
        }
    );
    const report = createEvalReport({
      provider: config.provider,
      model: config.model,
      scenarios,
    });
    const directory = resolve("test-results/agent-eval");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      resolve(directory, "report.json"),
      serializeEvalReport(report)
    );
    const rows = report.scenarios.map((scenario) => {
      const m = scenario.metrics;
      return `| ${scenario.id} | ${scenario.passed ? "PASS" : "FAIL"} | ${m.attempts} | ${m.toolCalls} | ${m.questions} | ${Math.max(0, m.questions - questionAllowance(scenario.id))} | ${m.inputTokens ?? "unknown"} | ${m.outputTokens ?? "unknown"} | ${m.unexpectedWrites} | ${(m.durationMs / 1000).toFixed(1)} |`;
    });
    writeFileSync(
      resolve(directory, "report.md"),
      [
        "# Agent evaluation",
        "",
        `Run: ${result.status}; ${report.provider} / ${report.model}`,
        "",
        "| Scenario | Result | Attempts | Tools | Questions | Excess questions | Input tokens | Output tokens | Unexpected writes | Seconds |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ...rows,
        "",
        "Questions are observed ask_user calls, not a semantic quality judgment. See failed checks in report.json.",
        "",
      ].join("\n")
    );
    if (process.env.BYTEBASE_AGENT_EVAL_BASELINE) {
      const baseline = parseEvalReport(
        readFileSync(process.env.BYTEBASE_AGENT_EVAL_BASELINE, "utf8")
      );
      const comparison = compareEvalReports(report, baseline);
      writeFileSync(
        resolve(directory, "comparison.json"),
        `${JSON.stringify(comparison, null, 2)}\n`
      );
      writeFileSync(
        resolve(directory, "comparison.md"),
        renderComparisonMarkdown(comparison)
      );
    }
    console.log(
      `Agent evaluation ${result.status}: ${report.scenarios.filter((scenario) => scenario.passed).length}/${report.scenarios.length}. Reports: test-results/agent-eval/`
    );
  }
}
