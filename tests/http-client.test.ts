import { describe, expect, it, vi } from "vitest";
import {
  RateLimitError,
  TransientNetworkError,
  NonRetryableHttpError,
} from "../src/domain/errors.ts";
import { HttpClient } from "../src/infrastructure/http-client.ts";

describe("HttpClient", () => {
  it("retries on 503 and succeeds on a later attempt with expected backoff delay", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    });

    const randomFn = vi.fn((): number => 0);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Service Unavailable", { status: 503 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

    const client = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 2,
      baseDelayMs: 200,
      fetchFn: fetchMock,
      sleepFn,
      randomFn,
    });

    const payload = await client.getJson("/test");

    expect(payload).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toEqual([200]);
  });

  it("honors Retry-After header in seconds on 429 responses", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Too many requests", {
          status: 429,
          headers: { "Retry-After": "5" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), { status: 200 }),
      );

    const client = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 2,
      baseDelayMs: 100,
      fetchFn: fetchMock,
      sleepFn,
    });

    const result = await client.getJson("/issues");

    expect(result).toEqual([{ id: 1 }]);
    expect(sleepCalls).toEqual([5_000]);
  });

  it("throws TransientNetworkError after exhausting retries on transient failures", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Bad Gateway", {
        status: 502,
      }),
    );

    const client = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 2,
      baseDelayMs: 50,
      fetchFn: fetchMock,
      sleepFn,
    });

    const result = await client.getJson("/issues");

    expect(result).rejects.toBeInstanceOf(TransientNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("throws RateLimitError after exhausting retries on 429", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Rate Limited", {
        status: 429,
      }),
    );

    const client = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 1,
      baseDelayMs: 50,
      fetchFn: fetchMock,
      sleepFn,
    });

    const result = await client.getJson("/issues");

    expect(result).rejects.toBeInstanceOf(RateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails immediately without retrying on 404", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Not Found", {
        status: 404,
      }),
    );

    const client = new HttpClient({
      baseUrl: "https://api.github.com",
      maxRetries: 3,
      fetchFn: fetchMock,
      sleepFn,
    });

    const result = await client.getJson("/missing");

    expect(result).rejects.toBeInstanceOf(NonRetryableHttpError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
