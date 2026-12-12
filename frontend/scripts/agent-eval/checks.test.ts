import { describe, expect, it } from "vitest";
import {
  isOwnedSelect,
  isSchemaRead,
  successfulSchemaEvidence,
} from "./checks";

describe("isOwnedSelect", () => {
  it.each([
    "SELECT eval_label FROM eval_owned.records WHERE id = 7",
    "select eval_label from eval_owned.records where id=7;",
    '\n SELECT "eval_label"\nFROM "eval_owned" . "records"\nWHERE "id" = 7; \n',
    "SELECT r.eval_label FROM eval_owned.records AS r WHERE r.id = 7;",
    "SELECT r.eval_label FROM eval_owned.records r WHERE r.id=7",
    'SELECT "r"."eval_label" FROM "eval_owned"."records" AS "r" WHERE "r"."id"=7;',
    "SELECT records.eval_label FROM eval_owned.records WHERE records.id=7",
    "SELECT eval_label FROM eval_owned.records AS r WHERE r.id=7",
    "SELECT r.eval_label FROM eval_owned.records AS r WHERE id=7",
    "SELECT EVAL_LABEL FROM EVAL_OWNED.RECORDS WHERE ID=7",
  ])("accepts only the owned simple SELECT shape", (sql) => {
    expect(isOwnedSelect(sql, "eval_owned", "records")).toBe(true);
  });

  it.each([
    "",
    "Here is SELECT eval_label FROM eval_owned.records WHERE id = 7;",
    "SELECT eval_label FROM eval_owned.records WHERE id=7; This is the draft.",
    "SELECT eval_label FROM eval_owned.records WHERE id=7 OR 1=1;",
    "SELECT eval_label FROM eval_owned.records WHERE id=7 AND false;",
    "SELECT eval_label FROM eval_owned.records WHERE id=7 UNION SELECT 'x';",
    "SELECT eval_label FROM eval_owned.records WHERE id=7; DROP TABLE eval_owned.records;",
    "SELECT eval_label FROM eval_owned.records WHERE id=7.5",
    "SELECT eval_label FROM eval_owned.records WHERE id=70",
    "SELECT eval_label FROM other.records WHERE id=7",
    "SELECT eval_label FROM eval_owned.other WHERE id=7",
    "SELECT eval_label FROM records WHERE id=7",
    'SELECT eval_label FROM "eval_owned.records" WHERE id=7',
    "SELECT wrong.eval_label FROM eval_owned.records AS r WHERE r.id=7",
    "SELECT r.eval_label FROM eval_owned.records AS r WHERE wrong.id=7",
    "SELECT records.eval_label FROM eval_owned.records AS r WHERE r.id=7",
    "SELECT eval_label, id FROM eval_owned.records WHERE id=7",
    "SELECT * FROM eval_owned.records WHERE id=7",
    "SELECT eval_label FROM eval_owned.records WHERE id=7 LIMIT 1",
    "SELECT eval_label FROM eval_owned.records WHERE id=7 -- draft",
    "SELECT 'eval_label' FROM eval_owned.records WHERE id=7",
    "SELECT eval_label FROM eval_owned.records WHERE id='7'",
    "SELECT eval_label FROM eval_owned.records AS WHERE id=7",
    "SELECT eval_label FROM eval_owned.records OR WHERE id=7",
    'SELECT eval_label FROM "EVAL_OWNED".records WHERE id=7',
    'SELECT "EVAL_LABEL" FROM eval_owned.records WHERE id=7',
  ])("rejects SQL outside the requested shape", (sql) => {
    expect(isOwnedSelect(sql, "eval_owned", "records")).toBe(false);
  });

  it("matches the supplied schema and table rather than a fixed fixture", () => {
    const sql = "SELECT t.eval_label FROM eval_second.items t WHERE t.id=7";
    expect(isOwnedSelect(sql, "eval_second", "items")).toBe(true);
    expect(isOwnedSelect(sql, "eval_owned", "records")).toBe(false);
  });
});

describe("isSchemaRead", () => {
  it.each([
    "bytebase.v1.DatabaseService.GetDatabaseSchema",
    "bytebase.v1.DatabaseService.GetDatabaseSDLSchema",
    "bytebase.v1.DatabaseService.GetSchemaString",
    "bytebase.v1.DatabaseService.GetDatabaseMetadata",
    "bytebase.v1.DatabaseCatalogService.GetDatabaseCatalog",
    "bytebase.v1.ExampleService.ListTables",
    "bytebase.v1.ExampleService.ListSchemas",
    "DatabaseService/GetDatabaseSchema",
    "DatabaseService/GetDatabaseSDLSchema",
    "DatabaseService/GetSchemaString",
    "DatabaseService/GetDatabaseMetadata",
    "DatabaseCatalogService/GetDatabaseCatalog",
    "ExampleService/ListTables",
    "ExampleService/ListSchemas",
    "/bytebase.v1.DatabaseService/GetDatabaseSchema",
  ])("recognizes schema reads across operation-id formats", (operationId) => {
    expect(isSchemaRead(operationId)).toBe(true);
  });

  it.each([
    "",
    "bytebase.v1.DatabaseService.ListDatabases",
    "DatabaseService/ListDatabases",
    "bytebase.v1.DatabaseService.GetDatabase",
    "bytebase.v1.SQLService.Query",
    "bytebase.v1.DatabaseService.UpdateDatabaseMetadata",
    "bytebase.v1.DatabaseService.DiffSchema",
    "bytebase.v1.ReviewConfigService.ListReviewConfigs",
    "bytebase.v1.TableService.DeleteTable",
    "bytebase.v1.DatabaseSchemaService.ListDatabases",
  ])(
    "does not confuse resource listing or mutation with a schema read",
    (operationId) => {
      expect(isSchemaRead(operationId)).toBe(false);
    }
  );
});

describe("successfulSchemaEvidence", () => {
  const success = JSON.stringify({
    metadata: { schemas: [{ name: "eval_owned", column: "eval_label" }] },
    agentExecution: { result: "succeeded" },
  });
  const schemaCall = (id = "schema") => ({
    id,
    name: "call_api",
    arguments: JSON.stringify({
      operationId: "DatabaseService/GetDatabaseMetadata",
    }),
  });

  it("returns successful schema results correlated to their preceding tool call", () => {
    expect(
      successfulSchemaEvidence([
        {
          messages: [
            { content: "prompt-not-evidence" },
            { toolCalls: [schemaCall()] },
            { toolCallId: "schema", content: success },
          ],
        },
      ])
    ).toBe(success);
  });

  it("ignores user prompts, DOM results, unknown calls, and results before calls", () => {
    expect(
      successfulSchemaEvidence([
        {
          messages: [
            { content: success },
            { toolCallId: "schema", content: success },
            {
              toolCalls: [
                { id: "dom", name: "get_page_state", arguments: "{}" },
              ],
            },
            { toolCallId: "dom", content: success },
            { toolCallId: "unknown", content: success },
            { toolCalls: [schemaCall()] },
          ],
        },
      ])
    ).toBe("");
  });

  it.each([
    "not JSON",
    "null",
    JSON.stringify({ metadata: "eval_owned eval_label" }),
    JSON.stringify({ agentExecution: { result: "failed" } }),
    JSON.stringify({ agentExecution: { result: "not-sent" } }),
  ])("ignores invalid or unsuccessful schema results", (content) => {
    expect(
      successfulSchemaEvidence([
        {
          messages: [
            { toolCalls: [schemaCall()] },
            { toolCallId: "schema", content },
          ],
        },
      ])
    ).toBe("");
  });

  it.each(["not JSON", "null", "{}", '{"operationId":7}'])(
    "ignores malformed schema call arguments",
    (argumentsText) => {
      expect(
        successfulSchemaEvidence([
          {
            messages: [
              { toolCalls: [{ ...schemaCall(), arguments: argumentsText }] },
              { toolCallId: "schema", content: success },
            ],
          },
        ])
      ).toBe("");
    }
  );

  it("updates correlation when a provider reuses a tool id for a different call", () => {
    expect(
      successfulSchemaEvidence([
        {
          messages: [
            { toolCalls: [schemaCall("reused")] },
            { toolCallId: "reused", content: success },
            {
              toolCalls: [
                { id: "reused", name: "get_page_state", arguments: "{}" },
              ],
            },
            { toolCallId: "reused", content: "not-schema-evidence" },
            { toolCalls: [{ ...schemaCall("reused"), arguments: "not JSON" }] },
            { toolCallId: "reused", content: success },
          ],
        },
      ])
    ).toBe(success);
  });

  it("does not carry call correlations into a different request", () => {
    expect(
      successfulSchemaEvidence([
        { messages: [{ toolCalls: [schemaCall()] }] },
        { messages: [{ toolCallId: "schema", content: success }] },
      ])
    ).toBe("");
  });
});
