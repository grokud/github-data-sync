import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { GitHubIssuesAdapter } from "../src/infrastructure/api-adapter.ts";
import { HttpClient } from "../src/infrastructure/http-client.ts";
import { SyncService } from "../src/services/sync-service.ts";

function loadSampleFixture(): unknown[] {
  const raw = readFileSync("tests/fixtures/github-issues-page-1.json", "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Expected fixture JSON to be an array'");
  }

  return parsed;
}

describe("SyncService", () => {
  it("normalizes valid fixture records and records invalid records in SyncSummary without aborting", async () => {
    const fixtureItems = loadSampleFixture();
    const validRecord = fixtureItems[0];
    const invalidRecord: Record<string, unknown> = {
      id: 999999,
      number: 42,
      title: "Broken date issue",
      state: "open",
      user: { login: "octocat" },
      labels: [],
      created_at: "not-a-valid-iso-date",
      updated_at: "2026-01-01T00:00:00Z",
      closed_at: null,
    };

    const pagePayload = validRecord
      ? [validRecord, invalidRecord]
      : [invalidRecord];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(pagePayload), { status: 200 }),
      );

    const httpClient = new HttpClient({
      baseUrl: "https://api.github.com",
      fetchFn: fetchMock,
      sleepFn: async () => {},
    });

    const adapter = new GitHubIssuesAdapter(httpClient, {
      owner: "octocat",
      repo: "Hello-World",
      perPage: 10,
      maxPages: 2,
    });

    const timestamps = [
      new Date("2026-11-29T06:00:00.000Z"),
      new Date("2026-11-29T06:00:02.500Z"),
    ];

    let clockIndex = 0;
    const service = new SyncService(adapter, {
      nowFn: (): Date => {
        const current =
          timestamps[clockIndex] ?? new Date("2026-11-29T06:00:02.500Z");
        clockIndex += 1;
        return current;
      },
    });

    const summary = await service.runSync();

    expect(summary.startedAt).toBe("2026-11-29T06:00:00.000Z");
    expect(summary.completedAt).toBe("2026-11-29T06:00:02.500Z");
    expect(summary.durationMs).toBe(2500);
    expect(summary.fetchedCount).toBe(pagePayload.length);
    expect(summary.succeededCount).toBe(validRecord ? 1 : 0);
    expect(summary.failedCount).toBe(1);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]?.recordId).toBe(999999);
    expect(summary.errors[0]?.code).toBe("PAYLOAD_VALIDATION_ERROR");
  });

  it("captures exhausted transport errors in SyncSummary instead of throwing unhandled rejections", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Service Unavailable", { status: 503 }),
      );

    const httpClient = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 1,
      baseDelayMs: 10,
      fetchFn: fetchMock,
      sleepFn: async () => {},
    });

    const adapter = new GitHubIssuesAdapter(httpClient, {
      owner: "octocat",
      repo: "Hello-World",
      perPage: 10,
      maxPages: 1,
    });

    const service = new SyncService(adapter);
    const summary = await service.runSync();

    expect(summary.fetchedCount).toBe(0);
    expect(summary.succeededCount).toBe(0);
    expect(summary.failedCount).toBe(1);
    expect(summary.errors[0]?.code).toBe("TRANSIENT_NETWORK_ERROR");
  });
});
