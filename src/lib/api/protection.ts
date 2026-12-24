import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { ACCESS_CODE_HEADER } from "@/lib/api/evaluate-contract";

/**
 * Abuse protection for live evaluations (each one is a billed Gemini request).
 *
 * - Access code: when DEMO_ACCESS_CODE is set, live evaluations require it. On
 *   Vercel the code is mandatory (without one, live evaluation is refused) unless
 *   PUBLIC_LIVE_INFERENCE=true opts in to a public demo with no code.
 * - Same-origin: browser requests from other sites are rejected.
 * - Rate limits and a concurrency cap, held in memory. They are best effort:
 *   each server instance counts separately and counters reset on cold start.
 *   The provider-side quota or budget cap is the hard limit.
 */

type Env = Record<string, string | undefined>;

export interface ProtectionConfig {
  accessCode: string | null;
  /** Refuse live evaluation entirely when no access code is configured. */
  requireAccessCode: boolean;
  perIp: { limit: number; windowMs: number };
  global: { limit: number; windowMs: number };
  maxConcurrent: number;
}

const positiveInt = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export function getProtectionConfig(env: Env = process.env): ProtectionConfig {
  return {
    accessCode: env.DEMO_ACCESS_CODE?.trim() || null,
    requireAccessCode: Boolean(env.VERCEL) && env.PUBLIC_LIVE_INFERENCE?.trim() !== "true",
    perIp: { limit: positiveInt(env.RATE_LIMIT_PER_IP, 5), windowMs: 10 * 60_000 },
    global: { limit: positiveInt(env.RATE_LIMIT_GLOBAL_PER_HOUR, 60), windowMs: 60 * 60_000 },
    maxConcurrent: positiveInt(env.MAX_CONCURRENT_EVALUATIONS, 2),
  };
}

export type GuardDecision =
  | { ok: true }
  | { ok: false; reason: "access_not_configured" | "unauthorized" | "forbidden" }
  | { ok: false; reason: "rate_limited" | "busy"; retryAfterSeconds: number };

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Client IP as reported by the platform proxy (Vercel sets x-real-ip). */
export function clientIp(request: Request): string {
  return (
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export function createGuard(config: ProtectionConfig, now: () => number = Date.now) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let active = 0;

  /** Count one request against a fixed window; returns seconds to wait when over the limit. */
  function take(key: string, limit: number, windowMs: number, commit: boolean): number | null {
    const t = now();
    let entry = windows.get(key);
    if (!entry || entry.resetAt <= t) entry = { count: 0, resetAt: t + windowMs };
    if (entry.count >= limit) return Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
    if (commit) {
      entry.count += 1;
      windows.set(key, entry);
    }
    return null;
  }

  function prune() {
    if (windows.size < 5_000) return;
    const t = now();
    for (const [key, entry] of windows) if (entry.resetAt <= t) windows.delete(key);
  }

  return {
    /** Cheap checks before the body is read. */
    checkRequest(request: Request): GuardDecision {
      // Same-origin: browsers send Origin (and Sec-Fetch-Site) on cross-site POSTs.
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      if (request.headers.get("sec-fetch-site") === "cross-site") return { ok: false, reason: "forbidden" };
      if (origin && host) {
        let originHost: string | null = null;
        try {
          originHost = new URL(origin).host;
        } catch {
          // Malformed Origin header: treat as foreign.
        }
        if (originHost !== host) return { ok: false, reason: "forbidden" };
      }

      if (!config.accessCode) {
        return config.requireAccessCode ? { ok: false, reason: "access_not_configured" } : { ok: true };
      }
      const supplied = request.headers.get(ACCESS_CODE_HEADER) ?? "";
      return timingSafeEqual(digest(supplied), digest(config.accessCode)) ? { ok: true } : { ok: false, reason: "unauthorized" };
    },

    /** Reserve capacity for one model call. Call release() when it finishes. */
    acquire(ip: string): GuardDecision {
      prune();
      if (active >= config.maxConcurrent) return { ok: false, reason: "busy", retryAfterSeconds: 5 };
      const ipWait = take(`ip:${ip}`, config.perIp.limit, config.perIp.windowMs, false);
      if (ipWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: ipWait };
      const globalWait = take("global", config.global.limit, config.global.windowMs, false);
      if (globalWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: globalWait };
      take(`ip:${ip}`, config.perIp.limit, config.perIp.windowMs, true);
      take("global", config.global.limit, config.global.windowMs, true);
      active += 1;
      return { ok: true };
    },

    release() {
      active = Math.max(0, active - 1);
    },
  };
}
