import type { FullConfig } from "@playwright/test";
import { readEvalConfig } from "../../../scripts/agent-eval/config";
import setup from "../framework/global-setup";

export default async function globalSetup(config: FullConfig) {
  readEvalConfig(process.env);
  if (
    config.workers !== 1 ||
    config.projects.some(
      (project) => project.retries || project.repeatEach !== 1
    )
  ) {
    throw new Error(
      "Agent evaluation requires one worker, no retries or repeats"
    );
  }
  await setup();
}
