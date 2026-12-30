export function getInitials(firstName: string | null, lastName: string | null, displayName: string | null): string {
  if (firstName && lastName) {
    return `${firstName[0]}${lastName[0]}`.toUpperCase();
  }
  if (displayName) {
    const parts = displayName.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return displayName.slice(0, 2).toUpperCase();
  }
  return "??";
}

export function getDisplayName(firstName: string | null, lastName: string | null, displayName: string | null): string {
  if (displayName) return displayName;
  if (firstName && lastName) return `${firstName} ${lastName}`;
  return firstName ?? lastName ?? "Unknown User";
}

/** Shown in place of a name when the author's account was deleted (forum author_id is ON DELETE SET NULL). */
export const DELETED_ACCOUNT_LABEL = "Deleted account";

/**
 * Display name for a forum author that may be gone: the name when the profile resolved, else
 * "Deleted account". A null author means the account was deleted — profiles_public admits every
 * author of forum content the viewer can see, so a live account never renders as deleted.
 */
export function authorDisplayName(
  author: { first_name: string | null; last_name: string | null; display_name: string | null } | null | undefined,
): string {
  return author ? getDisplayName(author.first_name, author.last_name, author.display_name) : DELETED_ACCOUNT_LABEL;
}

export function formatPrice(priceCents: number, currency: string): string {
  if (priceCents === 0) return "Free";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: priceCents % 100 === 0 ? 0 : 2,
    }).format(priceCents / 100);
  } catch {
    return `${(priceCents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Video storage as whole minutes with thousands separators: "1,234 min", "< 1 min". Never hours. */
export function formatStorageMinutes(minutes: number): string {
  if (minutes > 0 && minutes < 1) return "< 1 min";
  return `${Math.round(minutes).toLocaleString("en-US")} min`;
}

export function intervalToSeconds(interval: string | null): number {
  if (!interval) return 0;
  const match = interval.match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
  if (match) {
    const h = parseInt(match[1] ?? "0", 10);
    const m = parseInt(match[2], 10);
    const s = parseFloat(match[3]);
    return h * 3600 + m * 60 + s;
  }
  const tokens = interval.match(/(\d+)\s*(hour|minute|second|day)s?/g);
  if (tokens) {
    let total = 0;
    for (const t of tokens) {
      const [n, unit] = t.split(/\s+/);
      const v = parseInt(n, 10);
      if (unit.startsWith("day")) total += v * 86400;
      else if (unit.startsWith("hour")) total += v * 3600;
      else if (unit.startsWith("minute")) total += v * 60;
      else total += v;
    }
    return total;
  }
  return 0;
}

export function formatShortDuration(interval: string | null): string {
  const seconds = intervalToSeconds(interval);
  if (seconds === 0) return "—";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diff = Math.max(0, now - then);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} ${min === 1 ? "minute" : "minutes"} ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} ${hr === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(hr / 24);
  if (d < 7) return `${d} ${d === 1 ? "day" : "days"} ago`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w} ${w === 1 ? "week" : "weeks"} ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo} ${mo === 1 ? "month" : "months"} ago`;
  const y = Math.floor(d / 365);
  return `${y} ${y === 1 ? "year" : "years"} ago`;
}

/** Compact watch-time label: "1h 5m", "4m 12s", "38s"; "0m" for nothing watched. */
export function formatWatchTime(seconds: number): string {
  if (!seconds || seconds < 1) return "0m";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/** Player-style timestamp for a playhead position: "4:07", "1:02:45". */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * A watch-time TOTAL for stat cells, split so callers can style the unit: minutes under an hour
 * ("42" "min", "< 1" "min" for a few seconds), hours:minutes from an hour up ("1:30" "hrs"). Never a
 * decimal hour — "1.5 hrs" reads ambiguously; "1:30 hrs" doesn't.
 */
export function watchTotalParts(seconds: number): { value: string; unit: "min" | "hrs" } {
  const total = Math.max(0, Math.floor(seconds));
  if (total === 0) return { value: "0", unit: "min" };
  if (total < 60) return { value: "< 1", unit: "min" };
  if (total < 3600) return { value: String(Math.floor(total / 60)), unit: "min" };
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return { value: `${h}:${String(m).padStart(2, "0")}`, unit: "hrs" };
}

/** watchTotalParts as one string: "42 min", "1:30 hrs". */
export function formatWatchTotal(seconds: number): string {
  const { value, unit } = watchTotalParts(seconds);
  return `${value} ${unit}`;
}
