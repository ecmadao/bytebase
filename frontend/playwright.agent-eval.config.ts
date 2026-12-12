import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvalConfig } from "./scripts/agent-eval/config";
import base from "./playwright.config";

readEvalConfig(process.env);
process.env.BYTEBASE_E2E_PID_FILE ??= join(
  tmpdir(),
  `bytebase-agent-eval-${process.pid}.pid`
);

export default defineConfig({
  ...base,
  retries: 0,
  repeatEach: 1,
  workers: 1,
  forbidOnly: true,
  reporter: [["./tests/e2e/agent-eval/reporter.ts"]],
  globalSetup: "./tests/e2e/agent-eval/global-setup.ts",
  use: { ...base.use, trace: "off", screenshot: "off", video: "off" },
  projects: [
    base.projects![0],
    {
      ...base.projects![1],
      name: "agent-eval",
      testMatch: /agent-eval\/agent-eval\.spec\.ts/,
      testIgnore: [],
    },
  ],
});
