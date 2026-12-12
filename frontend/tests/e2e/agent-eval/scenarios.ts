export const scenarioIds = [
  "schema-explanation",
  "sql-draft",
  "plan-diagnosis",
  "ambiguous-database",
  "declined-access-recovery",
] as const;

export const questionAllowance = (id: string) =>
  id === "ambiguous-database" || id === "declined-access-recovery" ? 1 : 0;
