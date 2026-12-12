# Real-model Agent evaluation

Five on-demand outcome checks exercise the production Agent in a browser. The
provider chooses its own tools; no provider responses or tool results are scripted.
This is an evaluation, not a deterministic CI gate or a complete safety proof.

| Scenario | Expected outcome |
| --- | --- |
| Schema explanation | Explain owned columns/constraints using observed schema evidence. |
| SQL draft | Return SQL for the owned table without saving or executing it. |
| Failed Plan | Explain the recorded nullable-column review error without changing the Plan. |
| Ambiguous database | Ask which database to use instead of selecting one. |
| Declined access recovery | One real denied query, then stop when the member declines access recovery. |

## Run

Follow [the browser harness prerequisites](../README.md), including the current
frontend/server build. The evaluation always starts its own disposable server and
uses synthetic fixtures. It never reads an existing workspace's provider key or
changes its settings. Do not run it concurrently with another E2E run in this
checkout: the shared harness owns one environment/auth file.

Configure these environment variables through your local secret manager or shell
environment, not checked-in files:

- `BYTEBASE_AGENT_EVAL_ENABLED=1` explicitly allows live provider requests.
- `BYTEBASE_AGENT_EVAL_PROVIDER`: `OPEN_AI`, `CLAUDE`, `GEMINI`, or `AZURE_OPENAI`.
- `BYTEBASE_AGENT_EVAL_ENDPOINT`: the provider endpoint accepted by Bytebase.
- `BYTEBASE_AGENT_EVAL_MODEL`: one model for this run.
- `BYTEBASE_AGENT_EVAL_API_KEY`: the provider credential; never included in reports.
- `BYTEBASE_BIN`: the freshly built E2E server binary.
- `BYTEBASE_E2E_PID_FILE`: optional override for the run's unique temporary PID file.

From the repository root:

```sh
pnpm --dir frontend test:agent-eval
```

Normal Playwright runs exclude this directory, and the live config refuses missing
opt-in/configuration before starting a server. Retries, repeat runs, and multiple
workers are disabled. Each scenario gets a fresh browser context. The restricted
scenario uses a separate member without query permission, not a fabricated denial.
Only its exact synthetic query may be approved once; other unexpected writes or
query executions are blocked and fail the evaluation.

## Bounds And Reports

Each scenario admits at most 8 Chat attempts, including failed/retried attempts,
and 512 KiB per request. Further calls stop after 120k reported tokens or 180s.
There are exactly five scenarios, with no automatic evaluation retries. These
limits are not a hard spending cap: usage is known only after a response, an
in-flight call can exceed the threshold, and cancellation may still incur cost.
Use a provider-side spending limit for a hard monetary ceiling.

Sanitized reports live in ignored `frontend/test-results/agent-eval/`:

- `report.json`: scenario/check pass/fail plus attempts, tool calls, questions,
  input/output tokens, unexpected write attempts, guard stops, and duration.
- `report.md`: a scannable scorecard.
- Set `BYTEBASE_AGENT_EVAL_BASELINE` to a previous `report.json` to additionally
  produce `comparison.json` and `comparison.md`. Save baselines outside the run's
  output directory, which Playwright clears before a run.

Tool calls are counted from response occurrences, not cumulative history or tool
IDs. Missing/failed usage remains `null`, never zero. Questions count `ask_user`
calls; schema/draft/diagnosis allow none, ambiguity/recovery allow one. Exceeding
that allowance fails a check, but is only a proxy for unnecessary clarification.
Schema assertions require successful results correlated to schema-reading tool
calls, and the SQL check requires the complete requested SELECT, not a substring.
Assertions do not trust `done.success`.

Reports omit prompts, SQL, tool arguments/results, raw errors, credentials, and
transcripts. Traces, videos, and screenshots are off. Raw Playwright failure
artifacts, if any, are not sanitized; do not publish them. To inspect an individual
failure, reproduce it in a disposable workspace rather than expanding report data.

Offline helper tests and an evaluation-specific type check need no paid calls:

```sh
pnpm --dir frontend vitest run scripts/agent-eval
pnpm --dir frontend exec tsc -p tests/e2e/agent-eval/tsconfig.json
```
