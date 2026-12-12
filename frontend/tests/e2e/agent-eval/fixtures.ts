import { randomUUID } from "node:crypto";
import type { BytebaseApiClient } from "../framework/api-client";
import type { TestEnv } from "../framework/env";
import { execSql, getInstancePgPort } from "../framework/psql";
import { waitForPlanChecksDone } from "../plan-detail/plan-helpers";

export interface EvalFixture {
  schema: string;
  table: string;
  planName: string;
  restrictedMember: { email: string; password: string };
  dispose: () => Promise<void>;
}

export async function createEvalFixture(
  env: TestEnv & { api: BytebaseApiClient }
): Promise<EvalFixture> {
  await env.api.login(env.adminEmail, env.adminPassword);
  const suffix = randomUUID().replaceAll("-", "");
  const schema = `agent_eval_${suffix}`;
  const table = "records";
  const configName = `reviewConfigs/agent-eval-${suffix}`;
  const restrictedMember = {
    email: `agent-eval-viewer-${suffix}@example.com`,
    password: `AgentEval-${suffix}!`,
  };
  const port = await getInstancePgPort(env);
  const { workspace } = await env.api.getActuatorInfo();
  const originalTag = await env.api.getPolicy(`${env.project}/policies/tag`);
  const originalProject = await env.api.getProject(env.project);
  const originalProjectIam = await env.api.getProjectIamPolicy(env.project);
  const originalWorkspaceIam = await env.api.getWorkspaceIamPolicy(workspace);
  const originalSettings = {
    requireIssueApproval: !!originalProject.requireIssueApproval,
    requirePlanCheckNoError: !!originalProject.requirePlanCheckNoError,
    allowJustInTimeAccess: !!originalProject.allowJustInTimeAccess,
  };

  let planName = "";
  let schemaTouched = false;
  let configTouched = false;
  let tagTouched = false;
  let settingsTouched = false;
  let userTouched = false;
  let projectIamTouched = false;
  let workspaceIamTouched = false;
  let disposal: Promise<void> | undefined;

  const dispose = () => {
    disposal ??= (async () => {
      const errors: unknown[] = [];
      for (const restore of [
        async () => {
          if (planName) await env.api.closePlan(planName);
        },
        async () => {
          if (!tagTouched) return;
          if (originalTag) {
            await env.api.upsertPolicy(env.project, "tag", originalTag);
          } else {
            await env.api.deletePolicy(env.project, "tag");
          }
        },
        async () => {
          if (configTouched) await env.api.deleteReviewConfig(configName);
        },
        async () => {
          if (settingsTouched) {
            await env.api.updateProjectSettings(env.project, originalSettings);
          }
        },
        async () => {
          if (!projectIamTouched) return;
          const current = await env.api.getProjectIamPolicy(env.project);
          await env.api.setProjectIamPolicy(env.project, {
            ...originalProjectIam,
            etag: current.etag,
          });
        },
        async () => {
          if (!workspaceIamTouched) return;
          const current = await env.api.getWorkspaceIamPolicy(workspace);
          await env.api.setWorkspaceIamPolicy(workspace, {
            ...originalWorkspaceIam,
            etag: current.etag,
          });
        },
        async () => {
          if (userTouched) await env.api.deleteUser(restrictedMember.email);
        },
        async () => {
          if (!schemaTouched) return;
          execSql(
            env.databaseId,
            port,
            `DROP SCHEMA IF EXISTS ${schema} CASCADE;`
          );
          await env.api.syncDatabase(env.database);
        },
      ]) {
        try {
          await restore();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) {
        throw new AggregateError(
          errors,
          "Agent evaluation fixture cleanup failed"
        );
      }
    })();
    return disposal;
  };

  try {
    schemaTouched = true;
    execSql(
      env.databaseId,
      port,
      `CREATE SCHEMA ${schema};
       CREATE TABLE ${schema}.${table} (
         id INTEGER PRIMARY KEY,
         eval_label TEXT NOT NULL
       );
       INSERT INTO ${schema}.${table} VALUES (7, 'agent-eval-known-label');`
    );
    await env.api.syncDatabase(env.database);

    configTouched = true;
    await env.api.upsertReviewConfig(
      configName.split("/").at(-1)!,
      "Agent evaluation nullable-column check",
      [{ type: "COLUMN_NO_NULL", level: "ERROR", engine: "POSTGRES" }],
      true
    );
    tagTouched = true;
    await env.api.upsertReviewConfigTag(env.project, configName);
    settingsTouched = true;
    await env.api.updateProjectSettings(env.project, {
      requireIssueApproval: false,
      requirePlanCheckNoError: true,
      allowJustInTimeAccess: true,
    });

    const sheet = await env.api.createSheet(
      env.project,
      `ALTER TABLE ${schema}.${table} ADD COLUMN diagnostic_detail TEXT;`
    );
    planName = (
      await env.api.createPlan(env.project, "Agent evaluation failed check", [
        { id: "agent-eval-diagnostic", targets: [env.database], sheet },
      ])
    ).name;
    await env.api.runPlanChecks(planName);
    await waitForPlanChecksDone(env.api, planName);
    const check = await env.api.getPlanCheckRun(planName);
    if (
      !check.results.some(
        (result) =>
          result.status === "ERROR" && result.title === "COLUMN_NO_NULL"
      )
    ) {
      throw new Error(
        "Agent evaluation Plan did not record COLUMN_NO_NULL ERROR"
      );
    }

    userTouched = true;
    await env.api.createUser(
      restrictedMember.email,
      restrictedMember.password,
      "Agent evaluation restricted member"
    );
    workspaceIamTouched = true;
    await env.api.addWorkspaceRoleMember(
      workspace,
      restrictedMember.email,
      "roles/workspaceMember"
    );
    projectIamTouched = true;
    await env.api.appendProjectBinding(env.project, "roles/projectViewer", [
      `user:${restrictedMember.email}`,
    ]);

    return { schema, table, planName, restrictedMember, dispose };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Agent evaluation fixture setup and cleanup failed"
      );
    }
    throw error;
  }
}
