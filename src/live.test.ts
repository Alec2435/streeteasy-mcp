import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "./mcp";

function textPayload(result: unknown): Record<string, unknown> {
  assert.ok(result && typeof result === "object" && "content" in result);
  const blocks = (result as { content: unknown }).content as Array<{
    type: string;
    text?: string;
  }>;
  const block = blocks.find((candidate) => candidate.type === "text");
  assert.ok(block?.text);
  return JSON.parse(block.text) as Record<string, unknown>;
}

test(
  "live direct StreetEasy search returns an actual listing and details",
  { skip: process.env.STREETEASY_LIVE_TEST !== "1", timeout: 30_000 },
  async (context) => {
    const server = buildServer();
    const client = new Client({ name: "live-smoke-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const search = await client.callTool({
        name: "search_rentals",
        arguments: {
          areas: ["MANHATTAN"],
          maxPrice: 2_500,
          minBedrooms: 1,
          maxBedrooms: 1,
          sortBy: "LISTED_AT",
          sortDirection: "DESCENDING",
          perPage: 1,
          page: 1,
        },
      });
      assert.notEqual(search.isError, true);
      const searchPayload = textPayload(search);
      assert.equal(searchPayload.untrustedExternalData, true);
      const listings = searchPayload.listings as Array<Record<string, unknown>>;
      assert.ok(listings.length > 0);
      const listing = listings[0];
      const listingId = String(listing.id);
      assert.match(listingId, /^\d+$/);

      const details = await client.callTool({
        name: "get_rental_details",
        arguments: { listingId },
      });
      assert.notEqual(details.isError, true);
      const detailPayload = textPayload(details);
      assert.equal(detailPayload.untrustedExternalData, true);
      const rental = detailPayload.rentalByListingId as Record<string, unknown>;
      assert.equal(String(rental.id), listingId);
      context.diagnostic(
        `verified listing ${listingId}: $${String(listing.price)} ${String(listing.url)}`,
      );
    } finally {
      await client.close();
      await server.close();
    }
  },
);
