import assert from "node:assert/strict";
import test from "node:test";
import { Areas, Amenities } from "./constants";
import { buildSearchRentalsQuery, gqlValue } from "./queries";

test("search query renders validated enums and escapes strings", () => {
  const query = buildSearchRentalsQuery({
    filters: {
      rentalStatus: "ACTIVE",
      areas: [Areas.MANHATTAN],
      amenities: [Amenities.DISHWASHER],
      price: { lowerBound: 1_000, upperBound: 2_500 },
    },
    sorting: { attribute: "LISTED_AT", direction: "DESCENDING" },
    adStrategy: "NONE",
    userSearchToken: 'safe"token',
    perPage: 10,
    page: 1,
  });

  assert.match(query, /rentalStatus: ACTIVE/);
  assert.match(query, /attribute: LISTED_AT/);
  assert.match(query, /amenities: \[DISHWASHER\]/);
  assert.match(query, /userSearchToken: "safe\\"token"/);
});

test("query builder rejects injection and invalid boundary values", () => {
  assert.throws(() => gqlValue("ACTIVE } mutation", { enum: true }), /Invalid GraphQL enum/);
  assert.throws(
    () =>
      buildSearchRentalsQuery({
        filters: { rentalStatus: "ACTIVE", areas: [999_999 as never] },
        adStrategy: "NONE",
        userSearchToken: "token",
      }),
    /valid StreetEasy area code/,
  );
  assert.throws(
    () =>
      buildSearchRentalsQuery({
        filters: {
          rentalStatus: "ACTIVE",
          price: { lowerBound: 3_000, upperBound: 2_000 },
        },
        adStrategy: "NONE",
        userSearchToken: "token",
      }),
    /cannot exceed/,
  );
  assert.throws(
    () =>
      buildSearchRentalsQuery({
        filters: { rentalStatus: "ACTIVE" },
        adStrategy: "NONE",
        userSearchToken: "token",
        perPage: 101,
      }),
    /perPage/,
  );
});

test("generic GraphQL serialization rejects cycles and oversized objects", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => gqlValue(cyclic), /cycles/);
  const oversized = Object.fromEntries(
    Array.from({ length: 101 }, (_, index) => [`field${index}`, index]),
  );
  assert.throws(() => gqlValue(oversized), /at most 100 fields/);
});
