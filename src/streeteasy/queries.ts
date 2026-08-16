import { Amenities, Areas, type Amenity } from "./constants";
import type {
  SearchRentalsInput,
  SearchFilters,
  Sorting,
  NumberRange,
  Available,
} from "./types";

/**
 * Fragments shared by the search query. Kept as a top-level constant so it
 * can also be referenced by callers building custom queries via `client.request()`.
 */
export const SEARCH_RENTALS_FRAGMENTS = `
fragment LeadMediaForSRP on LeadMedia {
  __typename
  photo { __typename key }
  floorPlan { __typename key }
}
fragment OpenHouseForSRP on OpenHouseDigest {
  __typename
  startTime
  endTime
  appointmentOnly
}
fragment RentalListingDigestForSearchResults on SearchRentalListing {
  __typename
  id
  areaName
  availableAt
  bedroomCount
  buildingType
  fullBathroomCount
  furnished
  geoPoint { __typename latitude longitude }
  halfBathroomCount
  hasTour3d
  hasVideos
  isNewDevelopment
  leadMedia { __typename ...LeadMediaForSRP }
  leaseTermMonths
  livingAreaSize
  mediaAssetCount
  monthsFree
  noFee
  netEffectivePrice
  offMarketAt
  photos { __typename key }
  price
  priceChangedAt
  priceDelta
  slug
  sourceGroupLabel
  sourceType
  status
  street
  unit
  upcomingOpenHouse { __typename ...OpenHouseForSRP }
  urlPath
}
`;

const ENUM_RE = /^[A-Z_][A-Z0-9_]*$/;
const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;
const MAX_GQL_STRING_LENGTH = 8_192;
const MAX_GQL_ARRAY_LENGTH = 100;
const MAX_AREA_COUNT = 50;
const MAX_AMENITY_COUNT = 50;
const MAX_PAGE = 100_000;
const MAX_PER_PAGE = 100;
const MAX_RANGE_VALUE = 10_000_000;
const MAX_DATE_LENGTH = 64;
const MAX_GQL_DEPTH = 12;
const MAX_GQL_OBJECT_KEYS = 100;

const VALID_AREA_CODES = new Set<number>(Object.values(Areas));
const VALID_AMENITIES = new Set<string>(Object.values(Amenities));
const VALID_SORT_ATTRIBUTES = new Set<string>([
  "RECOMMENDED",
  "LISTED_AT",
  "PRICE",
  "SQFT",
]);
const VALID_SORT_DIRECTIONS = new Set<string>(["ASCENDING", "DESCENDING"]);

function assertBoundedString(value: unknown, label: string, max = MAX_GQL_STRING_LENGTH): string {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label} must be a bounded string without control characters`);
  }
  return value;
}

function assertFiniteNonnegativeNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_RANGE_VALUE) {
    throw new Error(`${label} must be a finite non-negative number`);
  }
  return value;
}

function assertInteger(value: unknown, label: string, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${label} must be a positive integer no greater than ${max}`);
  }
  return value as number;
}

function assertEnum(value: unknown, label: string, allowed: ReadonlySet<string>): string {
  if (typeof value !== "string" || !ENUM_RE.test(value) || !allowed.has(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function assertRange(value: NumberRange, label: string, integer = false): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const lower = value.lowerBound;
  const upper = value.upperBound;
  if (lower !== null && lower !== undefined) assertFiniteNonnegativeNumber(lower, `${label}.lowerBound`);
  if (upper !== null && upper !== undefined) assertFiniteNonnegativeNumber(upper, `${label}.upperBound`);
  if (integer) {
    if (lower !== null && lower !== undefined && !Number.isSafeInteger(lower)) {
      throw new Error(`${label}.lowerBound must be an integer`);
    }
    if (upper !== null && upper !== undefined && !Number.isSafeInteger(upper)) {
      throw new Error(`${label}.upperBound must be an integer`);
    }
  }
  if (lower !== null && lower !== undefined && upper !== null && upper !== undefined && lower > upper) {
    throw new Error(`${label}.lowerBound cannot exceed ${label}.upperBound`);
  }
}

/**
 * Serialize a JavaScript value as a GraphQL literal.
 *
 * We have to render enum values as bare identifiers (e.g. `LISTED_AT`), because
 * the StreetEasy server rejects them when sent as JSON strings in query
 * variables (it expects raw GraphQL enum tokens). This mirrors how the
 * StreetEasy frontend calls the API.
 */
interface GqlSerializationState {
  depth: number;
  seen: WeakSet<object>;
}

function serializeGqlValue(
  value: unknown,
  opts: { enum?: boolean },
  state: GqlSerializationState,
): string {
  if (state.depth > MAX_GQL_DEPTH) {
    throw new Error(`GraphQL values may be nested at most ${MAX_GQL_DEPTH} levels`);
  }
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot serialize non-finite number: ${value}`);
    }
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    if (value.length > MAX_GQL_ARRAY_LENGTH) {
      throw new Error(`GraphQL arrays may contain at most ${MAX_GQL_ARRAY_LENGTH} values`);
    }
    if (state.seen.has(value)) throw new Error("GraphQL values must not contain cycles");
    state.seen.add(value);
    try {
      return `[${value
        .map((item) =>
          serializeGqlValue(item, opts, {
            depth: state.depth + 1,
            seen: state.seen,
          }),
        )
        .join(", ")}]`;
    } finally {
      state.seen.delete(value);
    }
  }
  if (typeof value === "string") {
    assertBoundedString(value, "GraphQL string");
    if (opts.enum) {
      if (!ENUM_RE.test(value)) {
        throw new Error(
          `Invalid GraphQL enum value: ${JSON.stringify(value)} — expected uppercase identifier`,
        );
      }
      return value;
    }
    // GraphQL string literal — same encoding as JSON string
    return JSON.stringify(value);
  }
  if (typeof value === "object") {
    if (value === null || Array.isArray(value)) {
      throw new Error("GraphQL object must be a non-null record");
    }
    if (state.seen.has(value)) throw new Error("GraphQL values must not contain cycles");
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, item]) => item !== undefined,
    );
    if (entries.length > MAX_GQL_OBJECT_KEYS) {
      throw new Error(`GraphQL objects may contain at most ${MAX_GQL_OBJECT_KEYS} fields`);
    }
    state.seen.add(value);
    try {
      return `{ ${entries
      .map(([k, v]) => {
        if (!GRAPHQL_NAME_RE.test(k)) throw new Error(`Invalid GraphQL field name: ${k}`);
        return `${k}: ${serializeGqlValue(v, {}, { depth: state.depth + 1, seen: state.seen })}`;
      })
      .join(", ")} }`;
    } finally {
      state.seen.delete(value);
    }
  }
  throw new Error(`Unsupported type for GraphQL serialization: ${typeof value}`);
}

export function gqlValue(value: unknown, opts: { enum?: boolean } = {}): string {
  return serializeGqlValue(value, opts, { depth: 0, seen: new WeakSet<object>() });
}

function gqlNumberRange(r: NumberRange | undefined): string | null {
  if (!r) return null;
  assertRange(r, "number range");
  return `{ lowerBound: ${gqlValue(r.lowerBound)}, upperBound: ${gqlValue(r.upperBound)} }`;
}

function gqlAvailable(a: Available | undefined): string | null {
  if (!a) return null;
  if (!a || typeof a !== "object" || Array.isArray(a)) {
    throw new Error("available must be an object");
  }
  const start = a.startDate;
  const end = a.endDate;
  if ((start === null) === (end === null)) {
    throw new Error("available must specify exactly one date bound");
  }
  if (start !== null) assertBoundedString(start, "available.startDate", MAX_DATE_LENGTH);
  if (end !== null) assertBoundedString(end, "available.endDate", MAX_DATE_LENGTH);
  return `{ startDate: ${gqlValue(a.startDate)}, endDate: ${gqlValue(a.endDate)} }`;
}

function gqlFilters(f: SearchFilters): string {
  if (!f || typeof f !== "object" || Array.isArray(f)) {
    throw new Error("filters must be an object");
  }
  const parts: string[] = [];
  if (f.areas !== undefined) {
    if (!Array.isArray(f.areas) || f.areas.length > MAX_AREA_COUNT) {
      throw new Error(`filters.areas may contain at most ${MAX_AREA_COUNT} values`);
    }
    const areas = f.areas.map((area, index) => {
      if (!Number.isSafeInteger(area) || !VALID_AREA_CODES.has(area as number)) {
        throw new Error(`filters.areas[${index}] is not a valid StreetEasy area code`);
      }
      return String(area);
    });
    parts.push(`areas: [${areas.join(", ")}]`);
  }
  if (f.rentalStatus !== undefined) {
    parts.push(`rentalStatus: ${assertEnum(f.rentalStatus, "rental status", new Set(["ACTIVE"]))}`);
  }
  if (f.price !== undefined) parts.push(`price: ${gqlNumberRange(f.price)}`);
  if (f.bedrooms !== undefined) {
    assertRange(f.bedrooms, "bedrooms", true);
    parts.push(`bedrooms: ${gqlNumberRange(f.bedrooms)}`);
  }
  if (f.bathrooms !== undefined) parts.push(`bathrooms: ${gqlNumberRange(f.bathrooms)}`);
  if (f.amenities !== undefined) {
    if (!Array.isArray(f.amenities) || f.amenities.length > MAX_AMENITY_COUNT) {
      throw new Error(`filters.amenities may contain at most ${MAX_AMENITY_COUNT} values`);
    }
    const list = (f.amenities as Amenity[])
      .map((a, index) => assertEnum(a, `filters.amenities[${index}]`, VALID_AMENITIES))
      .join(", ");
    parts.push(`amenities: [${list}]`);
  }
  if (f.optionalAmenities !== undefined) {
    if (!Array.isArray(f.optionalAmenities) || f.optionalAmenities.length > MAX_AMENITY_COUNT) {
      throw new Error(`filters.optionalAmenities may contain at most ${MAX_AMENITY_COUNT} values`);
    }
    const list = (f.optionalAmenities as Amenity[])
      .map((a, index) => assertEnum(a, `filters.optionalAmenities[${index}]`, VALID_AMENITIES))
      .join(", ");
    parts.push(`optionalAmenities: [${list}]`);
  }
  if (f.petsAllowed !== undefined) parts.push(`petsAllowed: ${gqlValue(f.petsAllowed)}`);
  if (f.available !== undefined) parts.push(`available: ${gqlAvailable(f.available)}`);
  return `{ ${parts.join(", ")} }`;
}

function gqlSorting(s: Sorting): string {
  if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("sorting must be an object");
  const attribute = assertEnum(s.attribute, "sorting attribute", VALID_SORT_ATTRIBUTES);
  const direction = assertEnum(s.direction, "sorting direction", VALID_SORT_DIRECTIONS);
  return `{ attribute: ${attribute}, direction: ${direction} }`;
}

/**
 * Build the SearchRentalsFederated query with enum values inlined.
 *
 * Why this exists: the StreetEasy GraphQL server rejects enum values sent as
 * JSON strings in query variables (see e.g. `SortingAttributeInput`,
 * `RentalStatus`, `AdStrategy`). Rendering the entire input inline with bare
 * enum tokens is how the StreetEasy frontend calls the API, and the only
 * shape the server accepts today.
 */
export function buildSearchRentalsQuery(
  input: SearchRentalsInput & { adStrategy: string; userSearchToken: string },
): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("search input must be an object");
  }
  const sorting: Sorting = input.sorting ?? {
    attribute: "RECOMMENDED",
    direction: "DESCENDING",
  };

  const inputParts: string[] = [
    `sorting: ${gqlSorting(sorting)}`,
    `filters: ${gqlFilters(input.filters)}`,
    `adStrategy: ${assertEnum(input.adStrategy, "ad strategy", new Set(["NONE"]))}`,
    `userSearchToken: ${gqlValue(assertBoundedString(input.userSearchToken, "userSearchToken", 128))}`,
  ];
  if (input.perPage !== undefined) {
    inputParts.push(`perPage: ${assertInteger(input.perPage, "perPage", MAX_PER_PAGE)}`);
  }
  if (input.page !== undefined) {
    inputParts.push(`page: ${assertInteger(input.page, "page", MAX_PAGE)}`);
  }

  const inputLiteral = `{ ${inputParts.join(", ")} }`;

  return `
query SearchRentalsFederated {
  searchRentals(input: ${inputLiteral}) {
    __typename
    edges {
      __typename
      ... on OrganicRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        amenitiesMatch
        matchedAmenities
        missingAmenities
      }
      ... on FeaturedRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        amenitiesMatch
        matchedAmenities
        missingAmenities
      }
      ... on SponsoredRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        sponsoredSimilarityLabel
      }
    }
    totalCount
  }
}
${SEARCH_RENTALS_FRAGMENTS}
`;
}

/**
 * @deprecated The StreetEasy server changed to require enum literals inline
 * for `sorting.attribute`, `sorting.direction`, `rentalStatus`, `adStrategy`,
 * and `amenities`. Querying with this static template and JSON-stringified
 * enums in variables will fail with `VALIDATION_INVALID_TYPE_VARIABLE`.
 *
 * Use `buildSearchRentalsQuery(input)` instead, or pass a hand-built query
 * to `client.request()`. This export is preserved only so the shape of
 * fragments stays available for callers building custom queries.
 */
export const SEARCH_RENTALS_QUERY = `
query SearchRentalsFederated($input: SearchRentalsInput!) {
  searchRentals(input: $input) {
    __typename
    edges {
      __typename
      ... on OrganicRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        amenitiesMatch
        matchedAmenities
        missingAmenities
      }
      ... on FeaturedRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        amenitiesMatch
        matchedAmenities
        missingAmenities
      }
      ... on SponsoredRentalEdge {
        node { __typename ...RentalListingDigestForSearchResults }
        sponsoredSimilarityLabel
      }
    }
    totalCount
  }
}
${SEARCH_RENTALS_FRAGMENTS}
`;

export const RENTAL_LISTING_DETAILS_QUERY = `
  query RentalListingDetailsFederated($listingID: ID!) {
    rentalByListingId(id: $listingID) {
      __typename
      id
      offMarketAt
      availableAt
      buildingId
      status
      statusChanges {
        __typename
        status
        changedAt
      }
      createdAt
      updatedAt
      interestingChangeAt
      description
      media {
        __typename
        ...MediaInfo
      }
      propertyDetails {
        __typename
        ...PropertyInfo
      }
      mlsNumber
      backOffice {
        __typename
        brokerageListingId
      }
      pricing {
        __typename
        leaseTermMonths
        monthsFree
        noFee
        price
        priceDelta
        priceChanges {
          __typename
          changedAt
        }
      }
      recentListingsPriceStats {
        __typename
        rentalPriceStats {
          __typename
          medianPrice
        }
        salePriceStats {
          __typename
          medianPrice
        }
      }
      upcomingOpenHouses {
        __typename
        ...FederatedOpenHouseInfo
      }
      listingSource {
        __typename
        ...ListingSourceInfo
      }
      propertyHistory {
        __typename
        ...RentalPropertyHistory
      }
    }
    buildingByRentalListingId(id: $listingID) {
      __typename
      ...ListingBuildingInfo
    }
    getBuildingExpressByRentalListingId(id: $listingID) {
      __typename
      ...NearbySchools
    }
    getRelloRentalById(id: $listingID) {
      __typename
      ...RelloInfo
    }
    getRentalListingExpressById(id: $listingID) {
      __typename
      hasActiveBuildingShowcase
    }
  }
  fragment FederatedOpenHouseInfo on OpenHouse {
    __typename
    id
    startTime
    endTime
    appointmentOnly
  }
  fragment ListingBuildingInfo on Building {
    __typename
    id
    name
    type
    residentialUnitCount
    yearBuilt
    status
    additionalDetails {
      __typename
      leasingStartDate
      salesStartDate
    }
    address {
      __typename
      street
      city
      state
      zipCode
    }
    heroImage {
      __typename
      key
    }
    media {
      __typename
      photos {
        __typename
        key
      }
    }
    complex {
      __typename
      id
      name
    }
    area {
      __typename
      name
    }
    media {
      __typename
      photos {
        __typename
        key
      }
    }
    saleInventorySummary {
      __typename
      availableListingDigests {
        __typename
        id
      }
    }
    rentalInventorySummary {
      __typename
      availableListingDigests {
        __typename
        id
      }
    }
    isLandLease
    policies {
      __typename
      list
      petPolicy {
        __typename
        catsAllowed
        dogsAllowed
        maxDogWeight
        restrictedDogBreeds
      }
    }
    nearby {
      __typename
      transitStations {
        __typename
        name
        distance
        routes
        geo {
          __typename
          latitude
          longitude
        }
      }
    }
  }
  fragment ListingSourceInfo on ListingSource {
    __typename
    sourceType
  }
  fragment MediaInfo on Media {
    __typename
    photos {
      __typename
      key
    }
    floorPlans {
      __typename
      key
    }
    videos {
      __typename
      imageUrl
      id
      provider
    }
    tour3dUrl
    assetCount
  }
  fragment NearbySchools on BuildingExpress {
    __typename
    nearbySchools {
      __typename
      name
      district
      grades
      id
      idstr
      geoCenter {
        __typename
        latitude
        longitude
      }
    }
  }
  fragment PriceChangePercent on PriceChangeOfInterest {
    __typename
    pricePercentChange
  }
  fragment PropertyInfo on PropertyDetails {
    __typename
    address {
      __typename
      street
      houseNumber
      streetName
      city
      state
      zipCode
      unit
    }
    roomCount
    bedroomCount
    fullBathroomCount
    halfBathroomCount
    livingAreaSize
    amenities {
      __typename
      list
      doormanTypes
      parkingTypes
      sharedOutdoorSpaceTypes
      storageSpaceTypes
    }
    features {
      __typename
      list
      fireplaceTypes
      privateOutdoorSpaceTypes
      views
    }
  }
  fragment RelloInfo on RelloExpress {
    __typename
    rentalId
    ctaEnabled
    link
  }
  fragment RentalPropertyHistory on RentalListingChangesOfInterest {
    __typename
    listingId
    sourceGroupLabel
    photos {
      __typename
      key
    }
    offMarketAt
    rentalEventsOfInterest {
      __typename
      date
      price
      ...PriceChangePercent
      ... on RentalStatusChangeOfInterest {
        status
      }
    }
  }
`;
