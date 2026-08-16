import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_PENDING_REQUESTS,
  MAX_REQUEST_BYTES,
  STREETEASY_ENDPOINT,
  StreetEasyClient,
} from "./index";

function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

test("client always uses the fixed endpoint and honest bounded request", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const fetchMock: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return jsonResponse({ data: { ok: true } });
  };
  const client = new StreetEasyClient({
    fetch: fetchMock,
    minRequestIntervalMs: 0,
  });

  const result = await client.request<{ ok: boolean }>("query Test { ok }");
  assert.deepEqual(result, { ok: true });
  assert.equal(capturedUrl, STREETEASY_ENDPOINT);
  const headers = new Headers(capturedInit?.headers);
  assert.equal(headers.get("user-agent"), "streeteasy-mcp/0.1.0 (local stdio)");
  assert.equal(headers.has("origin"), false);
  assert.equal(headers.has("referer"), false);
});

test("proxy environment variables cannot alter the destination", async () => {
  const original = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://attacker.invalid:8080";
  let capturedUrl = "";
  try {
    const client = new StreetEasyClient({
      fetch: async (input) => {
        capturedUrl = String(input);
        return jsonResponse({ data: { ok: true } });
      },
      minRequestIntervalMs: 0,
    });
    await client.request("query Test { ok }");
    assert.equal(capturedUrl, STREETEASY_ENDPOINT);
  } finally {
    if (original === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = original;
  }
});

test("client rejects oversized and malformed responses", async () => {
  const oversized = new StreetEasyClient({
    fetch: async () => jsonResponse({ data: { text: "x".repeat(512) } }),
    maxResponseBytes: 64,
    minRequestIntervalMs: 0,
  });
  await assert.rejects(() => oversized.request("query Test { text }"), /byte limit/);

  const malformed = new StreetEasyClient({
    fetch: async () => new Response("not-json", { status: 200 }),
    minRequestIntervalMs: 0,
  });
  await assert.rejects(() => malformed.request("query Test { ok }"), /not valid JSON/);
});

test("client bounds outbound requests and direct listing IDs", async () => {
  let called = false;
  const client = new StreetEasyClient({
    fetch: async () => {
      called = true;
      return jsonResponse({ data: { ok: true } });
    },
    minRequestIntervalMs: 0,
  });
  await assert.rejects(
    () => client.request(`query Test { ${"x".repeat(MAX_REQUEST_BYTES)} }`),
    /byte limit/,
  );
  assert.equal(called, false);
  await assert.rejects(
    () => client.getRentalListingDetails("123 } mutation Evil { x"),
    /numeric StreetEasy listing id/,
  );
  assert.equal(called, false);
});

test("client aborts slow requests", async () => {
  const fetchMock: typeof fetch = async (_input, init) => {
    await new Promise<void>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    });
    throw new Error("unreachable");
  };
  const client = new StreetEasyClient({
    fetch: fetchMock,
    timeoutMs: 20,
    minRequestIntervalMs: 0,
  });
  await assert.rejects(() => client.request("query Test { ok }"), /timed out/);
});

test("client bounds the serialized request queue", async () => {
  const client = new StreetEasyClient({
    fetch: async () => jsonResponse({ data: { ok: true } }),
    minRequestIntervalMs: 0,
  });
  const total = MAX_PENDING_REQUESTS + 6;
  const results = await Promise.allSettled(
    Array.from({ length: total }, () => client.request("query Test { ok }")),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, MAX_PENDING_REQUESTS);
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, total - MAX_PENDING_REQUESTS);
  for (const result of rejected) {
    if (result.status === "rejected") assert.match(String(result.reason), /queue is full/);
  }
});
