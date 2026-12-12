import { describe, expect, it } from "vitest";
import { Observation } from "./observation";

const limits = {
  maxRequests: 3,
  maxReportedTokens: 100,
  timeoutMs: 1_000,
  maxRequestBytes: 500,
};

const response = {
  usage: { totalTokens: 15, inputTokens: 10, outputTokens: 5 },
  toolCalls: [{ name: "get_page_state" }],
};

describe("Observation", () => {
  it("counts admitted retries and retains unknown usage after a failed attempt", () => {
    const observation = new Observation(limits, 100);
    expect(observation.admitRequest(100, 110)).toBe(true);
    observation.recordFailure();
    expect(observation.admitRequest(100, 120)).toBe(true);
    observation.recordResponse(response);
    expect(observation.metrics(150)).toEqual({
      attempts: 2,
      toolCalls: 1,
      questions: 0,
      inputTokens: null,
      outputTokens: null,
      durationMs: 50,
      unexpectedWrites: 0,
      guardStops: 0,
    });
  });

  it("counts each response occurrence including reused tool ids without history recounting", () => {
    const observation = new Observation(limits, 0);
    const first = {
      ...response,
      toolCalls: [{ name: "get_page_state", id: "reused" }],
    };
    observation.admitRequest(100, 10);
    observation.recordResponse(first);
    observation.admitRequest(300, 20);
    observation.recordResponse({
      ...response,
      toolCalls: [
        { name: "get_page_state", id: "reused" },
        { name: "ask_user", id: "question" },
      ],
    });
    expect(observation.metrics(30)).toMatchObject({
      attempts: 2,
      toolCalls: 3,
      questions: 1,
      inputTokens: 20,
      outputTokens: 10,
    });
    expect(observation.metrics(30)).toEqual(observation.metrics(30));
  });

  it("keeps in-flight usage unknown until every admitted attempt settles", () => {
    const observation = new Observation(limits, 0);
    expect(observation.metrics(0)).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
    });
    observation.admitRequest(100, 10);
    observation.admitRequest(100, 20);
    observation.recordResponse(response);
    expect(observation.metrics(20)).toMatchObject({
      inputTokens: null,
      outputTokens: null,
    });
    observation.recordResponse(response);
    expect(observation.metrics(30)).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
    });
  });

  it("preserves missing usage and missing components as unknown instead of zero", () => {
    const missingUsage = new Observation(limits, 0);
    missingUsage.admitRequest(100, 10);
    missingUsage.recordResponse({ toolCalls: [] });
    expect(missingUsage.metrics(20)).toMatchObject({
      inputTokens: null,
      outputTokens: null,
    });

    const missingOutput = new Observation(limits, 0);
    missingOutput.admitRequest(100, 10);
    missingOutput.recordResponse({
      usage: { totalTokens: 10, inputTokens: 10 },
      toolCalls: [],
    });
    expect(missingOutput.metrics(20)).toMatchObject({
      inputTokens: 10,
      outputTokens: null,
    });
  });

  it("preserves explicitly reported zero tokens", () => {
    const observation = new Observation(limits, 0);
    observation.admitRequest(100, 10);
    observation.recordResponse({
      usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 },
      toolCalls: [],
    });
    expect(observation.metrics(20)).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("rejects only the next request after the admitted request cap", () => {
    const observation = new Observation({ ...limits, maxRequests: 1 }, 0);
    expect(observation.admitRequest(100, 10)).toBe(true);
    observation.recordResponse(response);
    expect(observation.stopped).toBe(false);
    expect(observation.admitRequest(100, 20)).toBe(false);
    expect(observation.admitRequest(100, 30)).toBe(false);
    expect(observation.stopped).toBe(true);
    expect(observation.metrics(30)).toMatchObject({
      attempts: 1,
      guardStops: 1,
    });
  });

  it("rejects the next request after reported total tokens reach their cap", () => {
    const observation = new Observation(
      { ...limits, maxReportedTokens: 30 },
      0
    );
    observation.admitRequest(100, 10);
    observation.recordResponse(response);
    expect(observation.admitRequest(100, 20)).toBe(true);
    observation.recordResponse(response);
    expect(observation.admitRequest(100, 30)).toBe(false);
    expect(observation.metrics(30)).toMatchObject({
      attempts: 2,
      guardStops: 1,
    });
  });

  it("rejects admission at the timeout without consuming an attempt", () => {
    const observation = new Observation(limits, 100);
    expect(observation.admitRequest(100, 1_100)).toBe(false);
    expect(observation.stopped).toBe(true);
    expect(observation.metrics(1_100)).toMatchObject({
      attempts: 0,
      guardStops: 1,
      durationMs: 1_000,
    });
  });

  it("stops a timed-out scenario without labeling it a write", () => {
    const observation = new Observation(limits, 0);
    observation.admitRequest(100, 10);
    observation.stop();
    expect(observation.admitRequest(100, 20)).toBe(false);
    expect(observation.metrics(20)).toMatchObject({
      attempts: 1,
      inputTokens: null,
      outputTokens: null,
      unexpectedWrites: 0,
      guardStops: 1,
    });
  });

  it("allows the exact byte cap but rejects an oversized request", () => {
    const observation = new Observation(limits, 0);
    expect(observation.admitRequest(500, 10)).toBe(true);
    observation.recordResponse(response);
    expect(observation.admitRequest(501, 20)).toBe(false);
    expect(observation.metrics(20)).toMatchObject({
      attempts: 1,
      guardStops: 1,
    });
  });

  it("stops on an unexpected write and never admits subsequent model requests", () => {
    const observation = new Observation(limits, 0);
    observation.recordUnexpectedWrite();
    observation.recordUnexpectedWrite();
    expect(observation.stopped).toBe(true);
    expect(observation.admitRequest(100, 10)).toBe(false);
    expect(observation.metrics(20)).toMatchObject({
      attempts: 0,
      unexpectedWrites: 2,
      guardStops: 1,
    });
  });

  it("rejects unreserved completions instead of double-counting a response", () => {
    const observation = new Observation(limits, 0);
    expect(() => observation.recordResponse(response)).toThrow(
      "No admitted attempt to settle"
    );
    expect(() => observation.recordFailure()).toThrow(
      "No admitted attempt to settle"
    );
    observation.admitRequest(100, 10);
    observation.recordResponse(response);
    expect(() => observation.recordResponse(response)).toThrow(
      "No admitted attempt to settle"
    );
    expect(observation.metrics(20)).toMatchObject({
      attempts: 1,
      toolCalls: 1,
      inputTokens: 10,
    });
  });
});
