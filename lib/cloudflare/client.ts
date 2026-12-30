import "server-only";

/**
 * Cloudflare Stream REST + GraphQL wrapper. Server-only — every call
 * carries the secret API token, which must never reach the browser.
 */

const API_BASE = "https://api.cloudflare.com/client/v4";
const STORAGE_USAGE_TIMEOUT_MS = 3000;

export class CloudflareApiError extends Error {
  readonly status: number;
  /** Set when an upload was refused because the account's video storage has no room for it. */
  readonly reason?: "storage_full";

  constructor(message: string, status: number, reason?: "storage_full") {
    super(message);
    this.name = "CloudflareApiError";
    this.status = status;
    this.reason = reason;
  }
}

function accountId(): string {
  const value = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!value) throw new CloudflareApiError("CLOUDFLARE_ACCOUNT_ID is not configured.", 500);
  return value;
}

function apiToken(): string {
  const value = process.env.CLOUDFLARE_STREAM_API_TOKEN;
  if (!value) throw new CloudflareApiError("CLOUDFLARE_STREAM_API_TOKEN is not configured.", 500);
  return value;
}

export interface CloudflareVideo {
  uid: string;
  readyToStream: boolean;
  status: { state: string; pctComplete?: string; errReasonCode?: string };
  duration: number;
  thumbnail: string;
}

export interface DirectUpload {
  uploadUrl: string;
  uid: string;
}

/**
 * Builds a tus `Upload-Metadata` header value: comma-separated
 * `key base64(value)` pairs. A `true` flag is emitted as a bare key.
 */
function buildUploadMetadata(entries: Record<string, string | boolean>): string {
  return Object.entries(entries)
    .map(([key, value]) => {
      if (value === false) return null;
      if (value === true) return key;
      return `${key} ${Buffer.from(value).toString("base64")}`;
    })
    .filter((part): part is string => part !== null)
    .join(",");
}

/** The numeric `errors[].code` values of a Cloudflare error body; empty when it isn't that shape. */
function errorCodes(body: string): number[] {
  try {
    const errors: unknown = (JSON.parse(body) as { errors?: unknown } | null)?.errors;
    if (!Array.isArray(errors)) return [];
    return errors
      .map((error: { code?: unknown } | null) => error?.code)
      .filter((code): code is number => typeof code === "number");
  } catch {
    return [];
  }
}

/**
 * Whether a refused upload creation means storage is full. Cloudflare applies its limits when the upload
 * URL is created and answers 413 or 429 with details in the body, but documents no storage-specific code:
 * https://developers.cloudflare.com/stream/faq/#is-there-a-limit-to-the-amount-of-videos-i-can-upload
 * Oversized files are rejected before this call, so a 413 is read as storage. A 429 can also mean too
 * many videos encoding or too many requests, so it counts only when the body mentions storage.
 */
function isStorageFull(status: number, body: string): boolean {
  return status === 413 || (status === 429 && /storage/i.test(body));
}

/**
 * Mints a one-time, resumable (tus) upload URL. The browser uploads
 * straight to this URL, so the API token never leaves the server. The
 * video is created with `requiresignedurls` — it is private from birth,
 * with no window in which a uid-only URL would play.
 */
export async function createTusUpload(params: {
  uploadLength: number;
  name: string;
  maxDurationSeconds: number;
  allowedOrigins?: string[];
}): Promise<DirectUpload> {
  const metadata: Record<string, string | boolean> = {
    name: params.name,
    maxdurationseconds: String(params.maxDurationSeconds),
    requiresignedurls: true,
  };
  if (params.allowedOrigins?.length) {
    metadata.allowedorigins = params.allowedOrigins.join(",");
  }

  const response = await fetch(`${API_BASE}/accounts/${accountId()}/stream?direct_user=true`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken()}`,
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(params.uploadLength),
      "Upload-Metadata": buildUploadMetadata(metadata),
    },
  });

  if (response.status !== 201) {
    const detail = await response.text().catch(() => "");
    if (response.status === 413 || response.status === 429) {
      console.error("[stream-upload] creation refused:", {
        status: response.status,
        codes: errorCodes(detail),
      });
    }
    throw new CloudflareApiError(
      `Direct upload creation failed (${response.status}). ${detail}`.trim(),
      response.status,
      isStorageFull(response.status, detail) ? "storage_full" : undefined,
    );
  }

  const uploadUrl = response.headers.get("Location");
  const uid = response.headers.get("stream-media-id");
  if (!uploadUrl || !uid) {
    throw new CloudflareApiError(
      "Direct upload response was missing the Location or stream-media-id header.",
      502,
    );
  }
  return { uploadUrl, uid };
}

/** Fetches the current encoding state of a video. */
export async function getVideoDetails(uid: string): Promise<CloudflareVideo> {
  const response = await fetch(`${API_BASE}/accounts/${accountId()}/stream/${uid}`, {
    headers: { Authorization: `Bearer ${apiToken()}` },
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.success) {
    throw new CloudflareApiError(`Failed to fetch video ${uid} (${response.status}).`, response.status);
  }
  return json.result as CloudflareVideo;
}

/** Deletes a video. A 404 is treated as success — the video is already gone. */
export async function deleteVideo(uid: string): Promise<void> {
  const response = await fetch(`${API_BASE}/accounts/${accountId()}/stream/${uid}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${apiToken()}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new CloudflareApiError(`Failed to delete video ${uid} (${response.status}).`, response.status);
  }
}

export interface StreamStorageUsage {
  /** Fractional minutes. */
  usedMinutes: number;
  /** Null when Cloudflare omits it. Can be 0, which callers must not divide by. */
  limitMinutes: number | null;
  videoCount: number | null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Reads the account's site-wide Stream storage, in minutes of video. Call it only behind an admin check
 * (see lib/queries/storage-usage.ts). Every result field is documented as optional, so a response without
 * the used minutes is an error, never a zero.
 * https://developers.cloudflare.com/api/resources/stream/subresources/videos/methods/storage_usage/
 */
export async function getStorageUsage(): Promise<StreamStorageUsage> {
  const url = `${API_BASE}/accounts/${accountId()}/stream/storage-usage`;
  const headers = { Authorization: `Bearer ${apiToken()}` };

  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(STORAGE_USAGE_TIMEOUT_MS),
    });
  } catch {
    throw new CloudflareApiError("Storage usage request timed out or could not connect.", 504);
  }

  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.success) {
    throw new CloudflareApiError(`Failed to fetch storage usage (${response.status}).`, response.status);
  }
  const usedMinutes = finiteOrNull(json.result?.totalStorageMinutes);
  if (usedMinutes === null) {
    throw new CloudflareApiError("Storage usage response was missing the used minutes.", 502);
  }
  return {
    usedMinutes,
    limitMinutes: finiteOrNull(json.result?.totalStorageMinutesLimit),
    videoCount: finiteOrNull(json.result?.videoCount),
  };
}

/** Runs a query against the Cloudflare GraphQL Analytics API. */
export async function queryStreamAnalytics<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${API_BASE}/graphql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json || json.errors) {
    throw new CloudflareApiError(`Stream analytics query failed (${response.status}).`, response.status);
  }
  return json.data as T;
}
