const identifier = '(?:"[A-Za-z_][A-Za-z0-9_]*"|[A-Za-z_][A-Za-z0-9_]*)';
const ownedSelect = new RegExp(
  `^\\s*SELECT\\s+(?:(${identifier})\\s*\\.\\s*)?(${identifier})` +
    `\\s+FROM\\s+(${identifier})\\s*\\.\\s*(${identifier})` +
    `(?:\\s+(?:AS\\s+)?(${identifier}))?\\s+WHERE\\s+` +
    `(?:(${identifier})\\s*\\.\\s*)?(${identifier})\\s*=\\s*7\\s*;?\\s*$`,
  "i"
);

const normalizeIdentifier = (value: string) =>
  value.startsWith('"') ? value.slice(1, -1) : value.toLowerCase();

export function isOwnedSelect(
  sql: string,
  schema: string,
  table: string
): boolean {
  const match = ownedSelect.exec(sql);
  if (!match) return false;
  const [
    ,
    projectionQualifier,
    projection,
    sourceSchema,
    sourceTable,
    alias,
    filterQualifier,
    filter,
  ] = match;
  if (
    alias &&
    /^(?:AS|AND|OR|SELECT|FROM|WHERE|UNION|JOIN|ON|LIMIT|OFFSET|GROUP|ORDER|HAVING)$/i.test(
      alias
    )
  )
    return false;
  const qualifier = normalizeIdentifier(alias ?? sourceTable);
  return (
    normalizeIdentifier(sourceSchema) === schema &&
    normalizeIdentifier(sourceTable) === table &&
    normalizeIdentifier(projection) === "eval_label" &&
    normalizeIdentifier(filter) === "id" &&
    (!projectionQualifier ||
      normalizeIdentifier(projectionQualifier) === qualifier) &&
    (!filterQualifier || normalizeIdentifier(filterQualifier) === qualifier)
  );
}

export function isSchemaRead(operationId: string): boolean {
  const method = operationId.replaceAll("/", ".").split(".").at(-1) ?? "";
  return /^(?:Get|List)[A-Za-z]*(?:Schema|Catalog|Tables|Metadata)[A-Za-z]*$/.test(
    method
  );
}

interface EvidenceRequest {
  messages: {
    toolCalls?: { id: string; name: string; arguments: string }[];
    toolCallId?: string;
    content?: string;
  }[];
}

export function successfulSchemaEvidence(requests: EvidenceRequest[]): string {
  const evidence: string[] = [];
  for (const request of requests) {
    const schemaCalls = new Map<string, boolean>();
    for (const message of request.messages) {
      if (message.toolCallId && schemaCalls.get(message.toolCallId)) {
        try {
          if (
            JSON.parse(message.content ?? "")?.agentExecution?.result ===
            "succeeded"
          ) {
            evidence.push(message.content!);
          }
        } catch {}
      }
      for (const call of message.toolCalls ?? []) {
        schemaCalls.set(call.id, false);
        if (call.name !== "call_api") continue;
        try {
          const operationId = JSON.parse(call.arguments)?.operationId;
          schemaCalls.set(
            call.id,
            typeof operationId === "string" && isSchemaRead(operationId)
          );
        } catch {}
      }
    }
  }
  return evidence.join("\n");
}
