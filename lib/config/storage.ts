/** Share of the video storage limit at which admins see the first warning, and the stronger one. */
export const STORAGE_WARNING_RATIO = 0.8;
export const STORAGE_CRITICAL_RATIO = 0.95;

/**
 * The longest video one upload may contain, sent to Cloudflare as `maxDurationSeconds`. Cloudflare counts
 * all of it as used storage until the upload completes or its link expires, so an upload can be refused
 * once less than this is left. https://developers.cloudflare.com/stream/pricing/
 */
export const UPLOAD_RESERVATION_SECONDS = 4 * 60 * 60;
export const UPLOAD_RESERVATION_MINUTES = UPLOAD_RESERVATION_SECONDS / 60;

export type StorageLevel = "ok" | "warning" | "critical";

export interface StorageCapacity {
  /** Whole minutes, rounded so that used + left equals the limit while under it. */
  usedMinutes: number;
  limitMinutes: number;
  leftMinutes: number;
  /** Rounded DOWN, so 94.9% never reads as 95% beside the milder warning. Over 100 when over the limit. */
  percentUsed: number;
  level: StorageLevel;
  /** Less is left than one upload reserves. */
  uploadsMayFail: boolean;
}

/**
 * Turns raw usage into what the UI shows. The level comes from the unrounded figures. Returns null when
 * the limit is missing or not positive, because no percentage or warning is meaningful then.
 */
export function storageCapacity(usedMinutes: number, limitMinutes: number | null): StorageCapacity | null {
  if (limitMinutes === null || !Number.isFinite(limitMinutes) || limitMinutes <= 0) return null;

  const ratio = usedMinutes / limitMinutes;
  const left = Math.max(0, limitMinutes - usedMinutes);
  const uploadsMayFail = left < UPLOAD_RESERVATION_MINUTES;
  let level: StorageLevel = "ok";
  if (ratio >= STORAGE_WARNING_RATIO) level = "warning";
  if (ratio >= STORAGE_CRITICAL_RATIO || uploadsMayFail) level = "critical";

  return {
    usedMinutes: Math.ceil(usedMinutes),
    limitMinutes,
    leftMinutes: Math.floor(left),
    percentUsed: Math.floor((usedMinutes * 100) / limitMinutes),
    level,
    uploadsMayFail,
  };
}
