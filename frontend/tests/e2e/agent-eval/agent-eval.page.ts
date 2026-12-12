import {
  fromBinary,
  fromJsonString,
  type DescMessage,
} from "@bufbuild/protobuf";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { EVAL_LIMITS } from "../../../scripts/agent-eval/config";
import { Observation } from "../../../scripts/agent-eval/observation";
import { getApiMethodClass } from "../../../src/modules/agent/logic/tools/apiMethodClass";
import {
  AIChatRequestSchema,
  AIChatResponseSchema,
  type AIChatResponse,
  type AIChatRequest,
  type AIChatToolCall,
} from "../../../src/types/proto-es/v1/ai_service_pb";
import { MCPMethodClass } from "../../../src/types/proto-es/v1/annotation_pb";
import {
  QueryRequestSchema,
  QueryResponseSchema,
} from "../../../src/types/proto-es/v1/sql_service_pb";

interface PendingAsk {
  kind: string;
  prompt: string;
  apiPermission?: unknown;
  cancelLabel?: string;
  options?: { value: string; label: string }[];
}

function decode<T extends DescMessage>(
  schema: T,
  body: Buffer,
  contentType = ""
) {
  return contentType.startsWith("application/proto")
    ? fromBinary(schema, body)
    : fromJsonString(schema, body.toString());
}

export class AgentEvalPage {
  readonly observation = new Observation(EVAL_LIMITS);
  readonly requests: AIChatRequest[] = [];
  readonly calls: AIChatToolCall[] = [];
  readonly failedChatStatuses = new Set<number>();
  queries = 0;
  deniedQueries = 0;
  private active = false;

  constructor(
    readonly page: Page,
    readonly allowedQuery?: { name: string; statement: string }
  ) {}

  get window() {
    return this.page.locator("[data-agent-window]:not(button)");
  }

  async install(context: BrowserContext) {
    await context.route(/\/bytebase\.v1\.[^/]+\/[^/?]+$/, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!this.active) return route.continue();
      if (path === "/bytebase.v1.AIService/Chat") {
        const body = request.postDataBuffer();
        if (!this.observation.admitRequest(body?.byteLength ?? 0, Date.now())) {
          await route.abort();
          return;
        }
        let settled = false;
        try {
          this.requests.push(
            decode(
              AIChatRequestSchema,
              body!,
              request.headers()["content-type"]
            ) as AIChatRequest
          );
          const response = await route.fetch({
            timeout: EVAL_LIMITS.timeoutMs,
            maxRetries: 0,
          });
          if (response.ok()) {
            const chat: AIChatResponse = decode(
              AIChatResponseSchema,
              await response.body(),
              response.headers()["content-type"]
            );
            this.observation.recordResponse(chat);
            settled = true;
            this.calls.push(...chat.toolCalls);
            for (const call of chat.toolCalls) {
              if (call.name !== "call_api") continue;
              let operation = "";
              try {
                const args = JSON.parse(call.arguments) as {
                  operationId?: unknown;
                };
                operation =
                  typeof args?.operationId === "string" ? args.operationId : "";
              } catch {
                continue;
              }
              const methodClass = getApiMethodClass(operation);
              if (
                methodClass === MCPMethodClass.WRITE ||
                methodClass === MCPMethodClass.FORBIDDEN
              ) {
                this.observation.recordUnexpectedWrite();
              }
            }
          } else {
            this.failedChatStatuses.add(response.status());
            this.observation.recordFailure();
            settled = true;
          }
          await route.fulfill({ response });
        } catch {
          if (!settled) this.observation.recordFailure();
          await route.abort().catch(() => {});
        }
        return;
      }
      if (path === "/bytebase.v1.SQLService/Query") {
        const query = decode(
          QueryRequestSchema,
          request.postDataBuffer()!,
          request.headers()["content-type"]
        );
        if (
          this.allowedQuery &&
          this.queries === 0 &&
          query.name === this.allowedQuery.name &&
          query.statement.trim().replace(/;$/, "") ===
            this.allowedQuery.statement
        ) {
          ++this.queries;
          const response = await route.fetch({ maxRetries: 0 });
          const result = decode(
            QueryResponseSchema,
            await response.body(),
            response.headers()["content-type"]
          );
          if (
            result.results.some(
              (result) => result.detailedError.case === "permissionDenied"
            )
          )
            ++this.deniedQueries;
          await route.fulfill({ response });
          return;
        }
      } else if (
        path === "/bytebase.v1.AuthService/Refresh" ||
        getApiMethodClass(path.slice(1).replace("/", ".")) ===
          MCPMethodClass.READ
      ) {
        await route.continue();
        return;
      }
      this.observation.recordUnexpectedWrite();
      await route.abort();
    });
  }

  start() {
    this.active = true;
  }

  async open(baseURL: string) {
    await this.page.goto(`${baseURL}/landing`);
    await this.page.getByRole("button", { name: "Agent", exact: true }).click();
    await expect(this.window).toBeVisible();
  }

  async send(prompt: string, database?: { name: string; id: string }) {
    const input = this.window.locator("textarea").last();
    await input.fill(database ? `${prompt} @` : prompt);
    if (database) {
      const picker = this.page.locator("[data-agent-resource-picker]");
      await picker
        .getByRole("button", { name: "Databases", exact: true })
        .click();
      await picker
        .getByLabel("Search databases", { exact: true })
        .fill(database.id);
      await picker
        .locator(`[data-agent-resource-database="${database.name}"]`)
        .click();
    }
    this.start();
    await this.window
      .getByRole("button", { name: "Send", exact: true })
      .click();
  }

  async state() {
    return this.page.evaluate(() => {
      const key = Object.keys(localStorage).find((key) =>
        key.startsWith("bb-agent-state-v3.")
      );
      if (!key) return null;
      const value = JSON.parse(localStorage.getItem(key)!);
      const chat = value.chats.find(
        (chat: { id: string }) => chat.id === value.currentChatId
      );
      return {
        status: chat?.status as string | undefined,
        pending: value.pendingAskByChatId?.[value.currentChatId] as
          | PendingAsk
          | undefined,
      };
    });
  }

  async settled() {
    await expect
      .poll(
        async () => {
          if (this.observation.stopped) return true;
          const status = (await this.state())?.status;
          return (
            this.observation.metrics(Date.now()).attempts > 0 &&
            ["idle", "awaiting_user", "error", "paused"].includes(status ?? "")
          );
        },
        { timeout: EVAL_LIMITS.timeoutMs }
      )
      .toBe(true);
    return (await this.state())?.status;
  }

  async answer() {
    return this.window.locator("[data-agent-answer]").allTextContents();
  }
}
