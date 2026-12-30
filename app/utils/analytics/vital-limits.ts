/**
 * The numbers every reader of a `web_vitals` event shares: the app beacon
 * (utils/shared/web-vitals.ts), the static-page script (build-static-page-activity-script.ts) and
 * the lake export (lambda/utils/lake/build-analytics-lake.ts). No imports, so all three can use it.
 */

/** Google's Core Web Vitals thresholds: [good up to, needs improvement up to]. */
export const VITAL_THRESHOLDS: Record<string, [number, number]> = {
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
};

/**
 * A value above this is a measurement artefact (a tab that was suspended mid-interaction, a clock
 * jump), not a slow page: 17 INP values over 10 s, the largest about five days, were stored between
 * 2026-10-24 and 2026-11-12. The beacons do not send such a value and the lake export leaves out
 * the ones already stored. CLS has no such bound.
 */
export const VITAL_MAX_PLAUSIBLE_MS: Record<string, number> = { INP: 60_000, LCP: 600_000, FCP: 600_000, TTFB: 600_000 };

/** False for a value that cannot be a real measurement of this metric. */
export function isPlausibleVital(metric: string, value: number): boolean {
  const max = VITAL_MAX_PLAUSIBLE_MS[metric];
  return max === undefined || value <= max;
}
