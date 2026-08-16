import type {
  RentalEdge,
  SearchRentalListing,
  SearchRentalsResponse,
} from "./streeteasy/types";
import { areaName } from "./areas";

const SE_BASE = "https://streeteasy.com";
const PHOTO_CDN = "https://photos.zillowstatic.com/fp";

/** Upper bounds for data crossing the MCP boundary. */
export const MAX_SEARCH_RESULTS = 100;
export const MAX_MEDIA_ITEMS = 50;
export const MAX_TEXT_LENGTH = 4_096;
export const MAX_ID_LENGTH = 256;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 200;
const MAX_NESTING_DEPTH = 12;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const DANGEROUS_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Normalize text received from StreetEasy before returning it to an agent.
 * Control characters are replaced with spaces so an upstream value cannot
 * create additional stdio frames, terminal escapes, or misleading lines.
 */
export function safeText(value: unknown, maxLength = MAX_TEXT_LENGTH): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, " ").slice(0, maxLength).trim();
}

function safeOptionalText(value: unknown, maxLength = MAX_TEXT_LENGTH): string | null {
  if (typeof value !== "string") return null;
  return safeText(value, maxLength) || null;
}

function safeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function safeNonNegativeInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

function safeStringArray(value: unknown, limit = MAX_MEDIA_ITEMS): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, limit)
    .map((item) => safeOptionalText(item))
    .filter((item): item is string => item !== null);
}

function hasControlCharacters(value: string): boolean {
  CONTROL_CHARS.lastIndex = 0;
  const result = CONTROL_CHARS.test(value);
  CONTROL_CHARS.lastIndex = 0;
  return result;
}

function isAllowedHttpsUrl(value: unknown, hosts: (host: string) => boolean): string | null {
  if (typeof value !== "string" || !value || value.length > MAX_TEXT_LENGTH) return null;
  // Do not repair control characters in a URL. Reject them so a value cannot
  // smuggle headers, lines, or a different URL through normalization.
  if (hasControlCharacters(value)) return null;
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !hosts(parsed.hostname.toLowerCase())
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isAllowedSubdomain(host: string, root: string): boolean {
  return host === root || host.endsWith(`.${root}`);
}

/** Validate a StreetEasy 3-D tour URL without ever following it. */
export function safeTour3dUrl(value: unknown): string | null {
  return isAllowedHttpsUrl(value, (host) =>
    isAllowedSubdomain(host, "streeteasy.com") ||
    isAllowedSubdomain(host, "matterport.com") ||
    isAllowedSubdomain(host, "zillowstatic.com"),
  );
}

/** Validate a provider-hosted video thumbnail URL. */
export function safeThumbnailUrl(value: unknown): string | null {
  return isAllowedHttpsUrl(value, (host) =>
    isAllowedSubdomain(host, "streeteasy.com") ||
    isAllowedSubdomain(host, "zillowstatic.com") ||
    isAllowedSubdomain(host, "ytimg.com") ||
    isAllowedSubdomain(host, "youtube.com") ||
    isAllowedSubdomain(host, "vimeocdn.com") ||
    isAllowedSubdomain(host, "vimeo.com"),
  );
}

/**
 * Resolve a StreetEasy photo/floorplan key to a CDN image URL. StreetEasy
 * photos are served from Zillow's CDN with a size suffix; "large"
 * (800x400) and "medium" (500x250) are the variants that resolve.
 */
export function photoUrl(
  key: string,
  size: "large" | "medium" = "large",
): string | null {
  const sfx = size === "medium" ? "se_medium_500_250" : "se_large_800_400";
  const cleanKey = safeOptionalText(key, MAX_ID_LENGTH);
  if (!cleanKey) return null;
  // Encode the key as one path segment. Even malformed upstream keys therefore
  // cannot escape Zillow's fixed CDN origin or add query parameters.
  const url = `${PHOTO_CDN}/${encodeURIComponent(cleanKey)}-${sfx}.jpg`;
  try {
    return new URL(url).origin === new URL(PHOTO_CDN).origin ? url : null;
  } catch {
    return null;
  }
}

interface KeyedPhoto {
  key?: string | null;
}

/** Map an array of {key} photo objects to CDN image URLs (skipping empties). */
export function photoUrls(
  photos: KeyedPhoto[] | undefined | null,
  size: "large" | "medium" = "large",
): string[] {
  if (!Array.isArray(photos)) return [];
  return photos
    .slice(0, MAX_MEDIA_ITEMS)
    .filter((p): p is { key: string } => Boolean(p && p.key))
    .map((p) => photoUrl(p.key, size))
    .filter((url): url is string => url !== null);
}

interface RawVideo {
  id?: string;
  provider?: string;
  imageUrl?: string | null;
}

export interface VideoLink {
  id: string | null;
  provider: string | null;
  watchUrl: string | null;
  thumbnailUrl: string | null;
}

function safeVideoId(value: unknown): string | null {
  const id = safeOptionalText(value, MAX_ID_LENGTH);
  return id ? id : null;
}

/** Turn raw video objects into playable links (YouTube/Vimeo) + thumbnails. */
export function videoLinks(videos: RawVideo[] | undefined | null): VideoLink[] {
  if (!Array.isArray(videos)) return [];
  return videos.slice(0, MAX_MEDIA_ITEMS).map((v) => {
    const providerName = safeOptionalText(v?.provider, 32);
    const provider = (providerName ?? "").toUpperCase();
    const id = safeVideoId(v?.id);
    let watchUrl: string | null = null;
    if (id && provider === "YOUTUBE") {
      const url = new URL("https://www.youtube.com/watch");
      url.searchParams.set("v", id);
      watchUrl = url.toString();
    } else if (id && provider === "VIMEO") {
      const url = new URL("https://vimeo.com/");
      url.pathname += encodeURIComponent(id);
      watchUrl = url.toString();
    }
    return {
      id,
      provider: providerName,
      watchUrl,
      thumbnailUrl: safeThumbnailUrl(v?.imageUrl),
    };
  });
}

/** Build a navigable StreetEasy URL from a listing's urlPath (which may start with `//`). */
export function listingUrl(urlPath: string | undefined, id: string): string {
  if (urlPath) {
    const cleaned = safeText(urlPath, MAX_TEXT_LENGTH).replace(/^\/+/, "");
    // A URL scheme in a path is never needed for a StreetEasy listing. Reject
    // it rather than accidentally turning an upstream value into a redirect.
    if (cleaned && !/^[a-z][a-z\d+.-]*:/i.test(cleaned)) {
      try {
        const candidate = new URL(`/${cleaned}`, SE_BASE);
        if (candidate.origin === SE_BASE) {
          return candidate.toString();
        }
      } catch {
        // Fall through to the ID-based URL.
      }
    }
  }
  const safeId = encodeURIComponent(safeText(id, MAX_ID_LENGTH) || "unknown");
  return `${SE_BASE}/rental/${safeId}`;
}

function edgeKind(edge: RentalEdge): string {
  switch (edge.__typename) {
    case "FeaturedRentalEdge":
      return "featured";
    case "SponsoredRentalEdge":
      return "sponsored";
    default:
      return "organic";
  }
}

/** Flatten a single search edge into a compact, agent-friendly listing object. */
function normalizeListing(edge: RentalEdge) {
  const n: SearchRentalListing = edge.node;
  const street = safeText(n.street);
  const unit = safeOptionalText(n.unit, 256);
  const bath =
    (safeNumber(n.fullBathroomCount) ?? 0) +
    (safeNumber(n.halfBathroomCount) ?? 0) * 0.5;
  const out: Record<string, unknown> = {
    id: safeText(n.id, MAX_ID_LENGTH),
    kind: edgeKind(edge),
    address: [street, unit].filter(Boolean).join(" ").trim(),
    street,
    unit,
    neighborhood: safeText(n.areaName),
    price: safeNumber(n.price),
    netEffectivePrice: safeNumber(n.netEffectivePrice),
    noFee: n.noFee === true,
    monthsFree: safeNumber(n.monthsFree),
    priceDelta: safeNumber(n.priceDelta),
    bedrooms: safeNumber(n.bedroomCount),
    bathrooms: bath,
    fullBathrooms: safeNumber(n.fullBathroomCount),
    halfBathrooms: safeNumber(n.halfBathroomCount),
    livingAreaSize: safeNumber(n.livingAreaSize),
    buildingType: safeText(n.buildingType, 128),
    furnished: n.furnished,
    status: safeText(n.status, 128),
    availableAt: safeOptionalText(n.availableAt, 128),
    leaseTermMonths: safeNumber(n.leaseTermMonths),
    isNewDevelopment: n.isNewDevelopment,
    hasVideos: n.hasVideos,
    hasTour3d: n.hasTour3d,
    mediaAssetCount: safeNonNegativeInteger(n.mediaAssetCount),
    sourceGroupLabel: safeText(n.sourceGroupLabel, 256),
    geo: n.geoPoint
      ? {
          latitude: safeNumber(n.geoPoint.latitude),
          longitude: safeNumber(n.geoPoint.longitude),
        }
      : null,
    url: listingUrl(n.urlPath, n.id),
    slug: safeText(n.slug, MAX_ID_LENGTH),
    leadPhotoUrl: n.leadMedia?.photo?.key
      ? photoUrl(n.leadMedia.photo.key)
      : null,
    photoUrls: photoUrls(n.photos),
  };

  // Amenity-match metadata only exists on organic/featured edges
  if ("amenitiesMatch" in edge) {
    out.amenitiesMatch = edge.amenitiesMatch === true;
    out.matchedAmenities = safeStringArray(edge.matchedAmenities);
    out.missingAmenities = safeStringArray(edge.missingAmenities);
  }
  return out;
}

export interface NormalizedSearch {
  totalCount: number;
  page: number;
  perPage: number;
  returned: number;
  listings: Record<string, unknown>[];
}

export function normalizeSearch(
  res: SearchRentalsResponse,
  opts: { page: number; perPage: number; noFeeOnly?: boolean },
): NormalizedSearch {
  const requestedPerPage =
    typeof opts.perPage === "number" && Number.isFinite(opts.perPage)
      ? Math.min(MAX_SEARCH_RESULTS, Math.max(1, Math.floor(opts.perPage)))
      : MAX_SEARCH_RESULTS;
  const page =
    typeof opts.page === "number" && Number.isFinite(opts.page) && opts.page >= 1
      ? Math.floor(opts.page)
      : 1;
  const edges = Array.isArray(res?.searchRentals?.edges)
    ? res.searchRentals.edges
    : [];
  let listings = edges
    .slice(0, MAX_SEARCH_RESULTS)
    .filter((e) => e && e.node)
    .map(normalizeListing);

  if (opts.noFeeOnly) {
    listings = listings.filter((l) => l.noFee === true);
  }
  listings = listings.slice(0, requestedPerPage);

  return {
    totalCount: safeNonNegativeInteger(res?.searchRentals?.totalCount),
    page,
    perPage: requestedPerPage,
    returned: listings.length,
    listings,
  };
}

/**
 * Recursively remove GraphQL metadata and bound/sanitize untrusted API data.
 * Objects use a null prototype and dangerous property names are skipped so a
 * hostile response cannot alter an output object's prototype.
 */
export function stripTypename<T>(value: T): T {
  const seen = new WeakSet<object>();

  function clean(input: unknown, depth: number): unknown {
    if (typeof input === "string") return safeText(input);
    if (input === null || typeof input !== "object") return input;
    if (depth > MAX_NESTING_DEPTH || seen.has(input)) return null;
    seen.add(input);

    if (Array.isArray(input)) {
      const out = input
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => clean(item, depth + 1));
      seen.delete(input);
      return out;
    }

    const out = Object.create(null) as Record<string, unknown>;
    let copied = 0;
    for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
      if (key === "__typename" || DANGEROUS_KEYS.has(key)) continue;
      if (copied >= MAX_OBJECT_KEYS) break;
      if (key === "tour3dUrl") {
        out[key] = safeTour3dUrl(raw);
      } else if (key === "imageUrl") {
        out[key] = safeThumbnailUrl(raw);
      } else {
        out[key] = clean(raw, depth + 1);
      }
      copied += 1;
    }
    seen.delete(input);
    return out;
  }

  return clean(value, 0) as T;
}

export { areaName };
