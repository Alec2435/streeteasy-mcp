import assert from "node:assert/strict";
import test from "node:test";
import { StreetEasyClient } from "./streeteasy/index";
import { Areas } from "./streeteasy/constants";

test(
  "live direct StreetEasy search returns an actual listing and details",
  { skip: process.env.STREETEASY_LIVE_TEST !== "1", timeout: 30_000 },
  async () => {
    const client = new StreetEasyClient();
    const result = await client.searchRentals({
      filters: {
        rentalStatus: "ACTIVE",
        areas: [Areas.MANHATTAN],
        price: { lowerBound: null, upperBound: 2_500 },
      },
      sorting: { attribute: "LISTED_AT", direction: "DESCENDING" },
      perPage: 1,
      page: 1,
    });
    assert.ok(result.searchRentals.totalCount > 0);
    assert.ok(result.searchRentals.edges.length > 0);
    const listingId = result.searchRentals.edges[0].node.id;
    assert.match(listingId, /^\d+$/);

    const details = await client.getRentalListingDetails(listingId);
    assert.equal(details.rentalByListingId.id, listingId);
  },
);
