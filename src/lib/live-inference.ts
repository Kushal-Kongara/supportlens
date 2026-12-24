import "server-only";
import { getProtectionConfig } from "@/lib/api/protection";

/**
 * Whether this deployment can run live evaluations, so the UI can hide the live
 * controls in demo mode. Mirrors the API's own refusal rules (no key, or on Vercel
 * no access code); the API still enforces them independently.
 */
export function isLiveInferenceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (!env.GEMINI_API_KEY?.trim()) return false;
  const protection = getProtectionConfig(env);
  return !(protection.requireAccessCode && !protection.accessCode);
}
