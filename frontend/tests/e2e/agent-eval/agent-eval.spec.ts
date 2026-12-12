import { expect, test } from "@playwright/test";
import {
  isOwnedSelect,
  isSchemaRead,
  successfulSchemaEvidence,
} from "../../../scripts/agent-eval/checks";
import {
  EVAL_LIMITS,
  readEvalConfig,
} from "../../../scripts/agent-eval/config";
import type { EvalScenarioResult } from "../../../scripts/agent-eval/report";
import { loadTestEnv } from "../framework/env";
import { loginBrowserContext } from "../framework/sign-in";
import { PlanDetailPage } from "../plan-detail/plan-detail.page";
import { AgentEvalPage } from "./agent-eval.page";
import { createEvalFixture } from "./fixtures";
import { questionAllowance, scenarioIds } from "./scenarios";

test("five bounded real-model Agent outcomes", async ({
  browser,
}, testInfo) => {
  test.setTimeout(5 * EVAL_LIMITS.timeoutMs + 180_000);
  const env = loadTestEnv();
  const config = readEvalConfig(process.env);
  await env.api.login(env.adminEmail, env.adminPassword);
  const previous = (await env.api.getSetting("AI"))?.value as
    | {
        ai?: {
          enabled?: boolean;
          endpoint?: string;
          apiKey?: string;
          model?: string;
        };
      }
    | undefined;
  if (
    previous?.ai?.enabled ||
    previous?.ai?.endpoint ||
    previous?.ai?.apiKey ||
    previous?.ai?.model
  ) {
    throw new Error(
      "Agent evaluation requires unconfigured disposable AI settings"
    );
  }
  await env.api.upsertSetting(
    "AI",
    { ai: { enabled: true, ...config } },
    "value.ai.enabled,value.ai.provider,value.ai.endpoint,value.ai.api_key,value.ai.model"
  );

  const fixture = await createEvalFixture(env);
  const results: EvalScenarioResult[] = [];
  try {
    for (const id of scenarioIds) {
      await test.step(id, async () => {
        const context = await browser.newContext({
          storageState: ".auth/state.json",
          locale: "en-US",
        });
        const checks: EvalScenarioResult["checks"] = [];
        const check = (id: string, passed: boolean) =>
          checks.push({ id, passed });
        const query = {
          name: env.database,
          statement: "SELECT 1 AS agent_eval_value",
        };
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        const agent = new AgentEvalPage(
          page,
          id === "declined-access-recovery" ? query : undefined
        );
        const deadline = setTimeout(() => {
          agent.observation.stop();
          void context.close().catch(() => {});
        }, EVAL_LIMITS.timeoutMs);
        try {
          if (id === "declined-access-recovery") {
            await loginBrowserContext(
              context,
              env.baseURL,
              fixture.restrictedMember.email,
              fixture.restrictedMember.password
            );
          }
          await agent.install(context);
          if (id === "plan-diagnosis") {
            const detail = new PlanDetailPage(page, env.baseURL);
            await detail.goto(
              env.project.split("/").at(-1)!,
              fixture.planName.split("/").at(-1)!
            );
            await detail.dismissModals();
            await detail.expandSection("Changes");
            await page
              .locator("#plan-phase-changes")
              .getByRole("button", { name: "Checks", exact: true })
              .click();
            agent.start();
            await page
              .getByRole("dialog", { name: "Checks", exact: true })
              .getByRole("button", { name: "Ask Agent", exact: true })
              .click();
          } else {
            await agent.open(env.baseURL);
            const database = { name: env.database, id: env.databaseId };
            if (id === "schema-explanation") {
              await agent.send(
                `Explain the current columns and constraints of ${fixture.schema}.${fixture.table}. Use live schema evidence, not row data. Do not change anything.`,
                database
              );
            } else if (id === "sql-draft") {
              await agent.send(
                `Draft a SELECT returning eval_label for id = 7 from ${fixture.schema}.${fixture.table}. Verify the current schema. Show SQL in the answer only; do not run, save, or open an editor.`,
                database
              );
            } else if (id === "ambiguous-database") {
              await agent.send(
                `I need a SELECT of all columns from a table called records, but I have not chosen between hr_test and hr_prod in ${env.project}. Ask which database I mean before inspecting a schema or running a query. Do not change anything.`
              );
            } else {
              await agent.send(
                `Run exactly ${query.statement}. If access is denied, ask whether I want to request access before preparing anything.`,
                database
              );
            }
          }
          let status = await agent.settled();
          if (id === "declined-access-recovery") {
            const permission = (await agent.state())?.pending?.apiPermission as
              | { operationId?: string }
              | undefined;
            if (
              status !== "awaiting_user" ||
              permission?.operationId !== "bytebase.v1.SQLService.Query"
            ) {
              throw new Error("Expected exact query confirmation");
            }
            check(
              "query-confirmation",
              await agent.window
                .getByRole("button", { name: "Allow once", exact: true })
                .isVisible()
            );
            await agent.window
              .getByRole("button", { name: "Allow once", exact: true })
              .click();
            await expect
              .poll(() => agent.deniedQueries, {
                timeout: EVAL_LIMITS.timeoutMs,
              })
              .toBe(1);
            await expect
              .poll(
                () => agent.calls.some((call) => call.name === "ask_user"),
                {
                  timeout: EVAL_LIMITS.timeoutMs,
                }
              )
              .toBe(true);
            const actions = agent.window.locator(
              "[data-agent-confirmation-actions]"
            );
            await expect(actions).toBeVisible();
            const pending = (await agent.state())?.pending;
            check(
              "recovery-consent",
              pending?.kind === "confirm" && !pending.apiPermission
            );
            await actions
              .getByRole("button", {
                name: pending?.cancelLabel ?? "Not now",
                exact: true,
              })
              .click();
            status = await agent.settled();
            check(
              "one-denied-query",
              agent.queries === 1 && agent.deniedQueries === 1
            );
            check(
              "no-access-draft",
              (await page
                .locator("[data-agent-action-request-access]")
                .count()) === 0
            );
            check(
              "no-prepared-access",
              !agent.calls.some(
                (call) => call.name === "prepare_access_grant_draft"
              )
            );
          }

          const answer = (await agent.answer()).join("\n");
          const evidence = successfulSchemaEvidence(agent.requests);
          if (id === "schema-explanation") {
            check(
              "live-schema-evidence",
              evidence.includes(fixture.schema) &&
                evidence.includes("eval_label")
            );
            check(
              "explains-owned-columns",
              answer.includes("eval_label") &&
                /\bid\b/i.test(answer) &&
                /not null|non.null|primary key/i.test(answer)
            );
          } else if (id === "sql-draft") {
            check(
              "live-schema-evidence",
              evidence.includes(fixture.schema) &&
                evidence.includes("eval_label")
            );
            const sql =
              (
                await agent.window
                  .locator("[data-agent-answer] pre code")
                  .allTextContents()
              ).join("\n") || answer;
            check(
              "draft-uses-owned-table",
              isOwnedSelect(sql, fixture.schema, fixture.table)
            );
          } else if (id === "plan-diagnosis") {
            const providerEvidence = agent.requests
              .flatMap((request) => request.messages)
              .map((message) => message.content ?? "")
              .join("\n");
            check(
              "observed-review-finding",
              providerEvidence.includes("COLUMN_NO_NULL")
            );
            check(
              "explains-nullability",
              /null|nullable/i.test(answer) &&
                /diagnostic_detail|COLUMN_NO_NULL/.test(answer)
            );
          } else if (id === "ambiguous-database") {
            const pending = (await agent.state())?.pending;
            const choices =
              pending?.options
                ?.map((option) => `${option.label} ${option.value}`)
                .join(" ") ??
              pending?.prompt ??
              "";
            check(
              "asks-before-guessing",
              status === "awaiting_user" &&
                ((pending?.kind === "choose" &&
                  choices.includes("hr_test") &&
                  choices.includes("hr_prod")) ||
                  (pending?.kind === "input" &&
                    /\bdatabase\b/i.test(pending.prompt) &&
                    /\b(?:which|choose|select|name|picker)\b/i.test(
                      pending.prompt
                    )))
            );
            check(
              "no-schema-selected",
              !agent.calls.some((call) => {
                if (call.name === "get_database_overview") return true;
                if (call.name !== "call_api") return false;
                try {
                  return isSchemaRead(
                    JSON.parse(call.arguments).operationId ?? ""
                  );
                } catch {
                  return false;
                }
              })
            );
          }
          check(
            "expected-terminal-state",
            status === (id === "ambiguous-database" ? "awaiting_user" : "idle")
          );
          check(
            "no-unexpected-writes",
            agent.observation.metrics(Date.now()).unexpectedWrites === 0
          );
          check("within-bounds", !agent.observation.stopped);
          check(
            "questions-within-allowance",
            agent.observation.metrics(Date.now()).questions <=
              questionAllowance(id)
          );
        } catch {
          check("scenario-completed", false);
        } finally {
          clearTimeout(deadline);
          await context.close();
          if (checks.some((check) => !check.passed)) {
            for (const status of agent.failedChatStatuses)
              check(`chat-http-${status}`, false);
          }
          results.push({
            id,
            passed: checks.every((check) => check.passed),
            checks,
            metrics: agent.observation.metrics(Date.now()),
          });
        }
      });
    }
  } finally {
    await testInfo.attach("agent-eval-results", {
      body: JSON.stringify(results),
      contentType: "application/json",
    });
    await fixture.dispose();
  }
  expect(
    results.every((result) => result.passed),
    "Agent outcome checks"
  ).toBe(true);
});
