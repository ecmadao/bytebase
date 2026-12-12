import type { EvalMetrics } from "./report";

export interface ObservationLimits {
  maxRequests: number;
  maxReportedTokens: number;
  timeoutMs: number;
  maxRequestBytes: number;
}

interface ResponseUsage {
  totalTokens: number;
  inputTokens?: number;
  outputTokens?: number;
}

const validCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const sumUsage = (current: number | null, value: unknown): number | null =>
  current !== null && validCount(value) && validCount(current + value)
    ? current + value
    : null;

export class Observation {
  private attempts = 0;
  private settled = 0;
  private reportedTokens = 0;
  private inputTokens: number | null = 0;
  private outputTokens: number | null = 0;
  private toolCalls = 0;
  private questions = 0;
  private unexpectedWrites = 0;
  private guardStopped = false;

  constructor(
    private readonly limits: ObservationLimits,
    private readonly startedAt = Date.now()
  ) {}

  get stopped(): boolean {
    return this.guardStopped;
  }

  stop(): void {
    this.guardStopped = true;
  }

  admitRequest(bytes: number, now: number): boolean {
    if (
      this.guardStopped ||
      !validCount(bytes) ||
      bytes > this.limits.maxRequestBytes ||
      this.attempts >= this.limits.maxRequests ||
      this.reportedTokens >= this.limits.maxReportedTokens ||
      now - this.startedAt >= this.limits.timeoutMs
    ) {
      this.guardStopped = true;
      return false;
    }
    this.attempts++;
    return true;
  }

  recordResponse<T extends { name: string }>(response: {
    usage?: ResponseUsage;
    toolCalls: readonly T[];
  }): void {
    this.settleAttempt();
    if (validCount(response.usage?.totalTokens))
      this.reportedTokens += response.usage.totalTokens;
    this.inputTokens = sumUsage(this.inputTokens, response.usage?.inputTokens);
    this.outputTokens = sumUsage(
      this.outputTokens,
      response.usage?.outputTokens
    );
    this.toolCalls += response.toolCalls.length;
    this.questions += response.toolCalls.filter(
      (call) => call.name === "ask_user"
    ).length;
  }

  recordFailure(): void {
    this.settleAttempt();
    this.inputTokens = null;
    this.outputTokens = null;
  }

  recordUnexpectedWrite(): void {
    this.unexpectedWrites++;
    this.guardStopped = true;
  }

  metrics(now: number): EvalMetrics {
    const inFlight = this.settled < this.attempts;
    return {
      attempts: this.attempts,
      toolCalls: this.toolCalls,
      questions: this.questions,
      inputTokens: inFlight ? null : this.inputTokens,
      outputTokens: inFlight ? null : this.outputTokens,
      durationMs: Math.max(0, now - this.startedAt),
      unexpectedWrites: this.unexpectedWrites,
      guardStops: Number(this.guardStopped),
    };
  }

  private settleAttempt(): void {
    if (this.settled >= this.attempts)
      throw new Error("No admitted attempt to settle");
    this.settled++;
  }
}
