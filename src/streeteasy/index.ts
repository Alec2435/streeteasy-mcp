import { randomUUID } from "node:crypto";
import type {
  QueryResponse,
  Variables,
  SearchRentalsInput,
  SearchRentalsResponse,
  RentalListingDetailsResponse,
} from "./types";
import {
  buildSearchRentalsQuery,
  RENTAL_LISTING_DETAILS_QUERY,
} from "./queries";

export const STREETEASY_ENDPOINT = "https://api-v6.streeteasy.com/";
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MIN_REQUEST_INTERVAL_MS = 250;
export const MAX_REQUEST_BYTES = 256 * 1024;
export const MAX_PENDING_REQUESTS = 4;
const LISTING_ID_RE = /^[1-9]\d{0,11}$/;

type FetchImplementation = typeof globalThis.fetch;

export interface StreetEasyConfig {
  /** Fetch implementation used by tests; production always targets the fixed endpoint. */
  fetch?: FetchImplementation;
  timeoutMs?: number;
  maxResponseBytes?: number;
  minRequestIntervalMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertPositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
  return value;
}

function assertNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
  return value;
}

async function readResponseBody(
  response: Response,
  maxResponseBytes: number,
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxResponseBytes) {
      throw new Error(
        `StreetEasy response exceeds the ${maxResponseBytes}-byte limit`,
      );
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxResponseBytes) {
      throw new Error(
        `StreetEasy response exceeds the ${maxResponseBytes}-byte limit`,
      );
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxResponseBytes) {
        await reader.cancel();
        throw new Error(
          `StreetEasy response exceeds the ${maxResponseBytes}-byte limit`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export class StreetEasyClient {
  private readonly fetch: FetchImplementation;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly minRequestIntervalMs: number;
  private lastRequestStartedAt = 0;
  private requestTail: Promise<void> = Promise.resolve();
  private pendingRequests = 0;

  constructor(config: StreetEasyConfig = {}) {
    const fetchImplementation =
      config.fetch ?? globalThis.fetch?.bind(globalThis);
    if (!fetchImplementation) {
      throw new Error("Node.js 20 or a fetch implementation is required");
    }
    this.fetch = fetchImplementation;
    this.timeoutMs = assertPositive(
      config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      "timeoutMs",
    );
    this.maxResponseBytes = assertPositive(
      config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
      "maxResponseBytes",
    );
    this.minRequestIntervalMs = assertNonNegative(
      config.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS,
      "minRequestIntervalMs",
    );
  }

  /**
   * Execute a GraphQL query
   * @param document The GraphQL query or mutation
   * @param variables Optional variables for the query
   * @returns The query result
   */
  public async request<TData>(
    document: string,
    variables?: Variables,
  ): Promise<TData> {
    if (this.pendingRequests >= MAX_PENDING_REQUESTS) {
      throw new Error(`request queue is full (maximum ${MAX_PENDING_REQUESTS})`);
    }
    this.pendingRequests += 1;
    let release!: () => void;
    const previous = this.requestTail;
    this.requestTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      const elapsed = Date.now() - this.lastRequestStartedAt;
      const delay = this.minRequestIntervalMs - elapsed;
      if (delay > 0) await sleep(delay);
      this.lastRequestStartedAt = Date.now();
      return await this.performRequest<TData>(document, variables);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`StreetEasy GraphQL Error: ${message}`);
    } finally {
      release();
      this.pendingRequests -= 1;
    }
  }

  private async performRequest<TData>(
    document: string,
    variables?: Variables,
  ): Promise<TData> {
    const payload =
      variables === undefined
        ? { query: document }
        : { query: document, variables };
    const requestBody = JSON.stringify(payload);
    if (new TextEncoder().encode(requestBody).byteLength > MAX_REQUEST_BYTES) {
      throw new Error(`request exceeds the ${MAX_REQUEST_BYTES}-byte limit`);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetch(STREETEASY_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "streeteasy-mcp/0.1.0 (local stdio)",
        },
        body: requestBody,
        signal: controller.signal,
      });

      const responseBody = await readResponseBody(response, this.maxResponseBytes);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      let result: QueryResponse<TData>;
      try {
        result = JSON.parse(responseBody) as QueryResponse<TData>;
      } catch {
        throw new Error("response was not valid JSON");
      }
      if (!result || typeof result !== "object") {
        throw new Error("response was not a GraphQL object");
      }
      if (result.errors && result.errors.length > 0) {
        throw new Error(`upstream returned ${result.errors.length} GraphQL error(s)`);
      }
      if (!("data" in result)) {
        throw new Error("response did not contain GraphQL data");
      }
      return result.data;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`request timed out after ${this.timeoutMs}ms`);
      }
      throw new Error(
        `request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Search for rental listings.
   *
   * Note on implementation: the StreetEasy GraphQL server rejects enum values
   * sent as JSON strings in query variables (e.g. `sorting.attribute`,
   * `rentalStatus`, `adStrategy`). We therefore build the query with all enum
   * values inlined as bare GraphQL tokens via `buildSearchRentalsQuery`, and
   * issue the request without variables. This mirrors how the StreetEasy
   * frontend calls the same endpoint.
   *
   * @param input Search parameters
   * @returns Search results
   */
  public async searchRentals(
    input: SearchRentalsInput,
  ): Promise<SearchRentalsResponse> {
    const inputWithDefaults = {
      ...input,
      adStrategy: input.adStrategy || "NONE",
      userSearchToken: input.userSearchToken || randomUUID(),
    };

    const query = buildSearchRentalsQuery(inputWithDefaults);
    return this.request<SearchRentalsResponse>(query);
  }

  /**
   * Get detailed information about a specific rental listing
   * @param listingID The ID of the rental listing to fetch
   * @returns Detailed rental listing information
   */
  public async getRentalListingDetails(
    listingID: string,
  ): Promise<RentalListingDetailsResponse> {
    if (!LISTING_ID_RE.test(listingID)) {
      throw new Error("listingID must be a numeric StreetEasy listing id");
    }
    return this.request<RentalListingDetailsResponse>(
      RENTAL_LISTING_DETAILS_QUERY,
      { listingID },
    );
  }
}

// Export types and constants for external use
export * from "./types";
export * from "./constants";
