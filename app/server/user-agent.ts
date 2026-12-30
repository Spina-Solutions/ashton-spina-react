/**
 * Lightweight UA string parser for grouping requests by browser/agent.
 *
 * Detection priority:
 *  1. Known bots / crawlers (return immediately with a bot label)
 *  2. Special mobile apps that embed UA strings (WhatsApp, Telegram, etc.)
 *  3. Browser engine detection (most-specific-first to avoid false positives)
 *  4. Platform/OS extraction (for labels / CSV)
 *  5. Device form factor (phone / tablet / desktop) for traffic rollups
 *
 * Returns a human-readable `label` suitable as a grouping key,
 * e.g. "Chrome (macOS)", "Firefox (Android)", "Googlebot".
 */

import type { DeviceFormFactor } from "./device-form-factor";
import { inferUserAgentDeviceFormFactor } from "./infer-device-form-factor";

export interface ParsedUserAgent {
  /** Human-readable agent name, e.g. "Chrome", "Googlebot" */
  browser: string;
  /** OS / device platform, e.g. "macOS", "iOS", "Windows". Empty for bots. */
  platform: string;
  /** Grouping key combining browser + platform, e.g. "Chrome (macOS)" */
  label: string;
  /** True when the UA was identified as a bot, crawler, or automated client. */
  isBot: boolean;
  /** Device class for dashboards (not OS-specific). */
  deviceFormFactor: DeviceFormFactor;
}

// ─── Bot detection table ──────────────────────────────────────────────────
// Checked before browser detection; any match returns the bot name directly.
// Ordered from most-specific to least-specific to avoid early exits on generic strings.

const BOT_PATTERNS: [pattern: RegExp, name: string][] = [
  [/jobcrawls-healthcheck/i, "JobCrawls HealthCheck"],
  [/googlebot[- ]image/i, "Googlebot"],
  [/googlebot[- ]news/i, "Googlebot"],
  [/googlebot[- ]video/i, "Googlebot"],
  [/googleother/i, "GoogleOther"],
  [/google-extended/i, "Google Extended"],
  [/adsbot-google/i, "AdsBot-Google"],
  [/mediapartners-google/i, "Mediapartners-Google"],
  // Google Ads' landing-page review: opens each ad's final URL with a made-up gclid, from the US,
  // so it would otherwise count as a paid Google Ads arrival.
  [/google-adwords-(express|instant)/i, "Google Ads Review"],
  [/apis-google/i, "APIs-Google"],
  // Fetches a page for Google's text-to-speech: a person may have asked, but they listen through
  // Google and never see the page (no visit, no second page, no Apply), so it is not a visitor.
  [/google-read-aloud/i, "Google Read Aloud"],
  [/googlebot/i, "Googlebot"],
  [/bingbot/i, "Bingbot"],
  [/bingpreview/i, "Bing Preview"],
  [/yandexbot|yandex\//i, "Yandex Bot"],
  [/baiduspider/i, "Baidu Spider"],
  [/duckduckbot/i, "DuckDuckBot"],
  [/applebot/i, "Applebot"],
  [/yahoo.*slurp/i, "Yahoo Slurp"],
  [/facebookbot|facebookexternalhit/i, "Facebook"],
  [/linkedinbot/i, "LinkedIn Bot"],
  [/twitterbot/i, "Twitter Bot"],
  [/whatsapp/i, "WhatsApp"],
  [/telegrambot/i, "Telegram Bot"],
  [/slackbot/i, "Slack Bot"],
  [/discordbot/i, "Discord Bot"],
  [/petalbot/i, "Huawei PetalBot"],
  [/ahrefsbot/i, "AhrefsBot"],
  [/mj12bot/i, "Majestic Bot"],
  [/semrushbot/i, "SEMrush Bot"],
  [/sogou/i, "Sogou Spider"],
  [/ia_archiver|archive\.org_bot/i, "Archive.org"],
  [/msnbot/i, "MSN Bot"],
  [/exabot/i, "Exabot"],
  [/dotbot/i, "DotBot"],
  [/rogerbot/i, "Rogerbot"],
  [/uptimerobot/i, "UptimeRobot"],
  [/pingdom/i, "Pingdom"],
  [/gtmetrix/i, "GTmetrix"],
  // Chrome without a window: a program, never a visitor.
  [/headlesschrome|phantomjs/i, "Headless browser"],
  [/spider|crawler|scraper|bot\b/i, "Other Bot"],
];

// ─── Browser detection table ──────────────────────────────────────────────
// Checked in order; first match wins.
// Edge, Opera, Samsung etc. must come before Chrome because their UA strings
// also contain "Chrome/".

const BROWSER_PATTERNS: [pattern: RegExp, name: string][] = [
  [/SamsungBrowser/i, "Samsung Browser"],
  [/UCBrowser/i, "UC Browser"],
  [/YaBrowser/i, "Yandex Browser"],
  [/OPR\//i, "Opera"],
  [/Edg\/|Edge\//i, "Edge"],
  [/Chrome\/.*Mobile|Mobile.*Chrome\//i, "Chrome"],
  [/Chrome\//i, "Chrome"],
  [/Firefox\//i, "Firefox"],
  // Safari UA contains "Safari/" but genuine Safari does NOT contain "Chrome/" or "Firefox/"
  [/Safari\/(?!.*Chrome\/)(?!.*Firefox\/)/i, "Safari"],
  [/MSIE|Trident\//i, "Internet Explorer"],
];

// ─── Platform detection table ─────────────────────────────────────────────

const PLATFORM_PATTERNS: [pattern: RegExp, name: string][] = [
  [/iPhone|iPad/i, "iOS"],
  [/Android/i, "Android"],
  [/CrOS/i, "ChromeOS"],
  [/Windows/i, "Windows"],
  [/Macintosh|Mac OS X/i, "macOS"],
  [/Linux/i, "Linux"],
];

function detectPlatform(ua: string): string {
  for (const [pattern, name] of PLATFORM_PATTERNS) {
    if (pattern.test(ua)) return name;
  }
  return "Unknown";
}

function detectBrowser(ua: string): string {
  for (const [pattern, name] of BROWSER_PATTERNS) {
    if (pattern.test(ua)) return name;
  }
  return "Other";
}

export function parseUserAgentBrowser(userAgent: string): ParsedUserAgent {
  if (!userAgent || !userAgent.trim()) {
    return {
      browser: "Unknown",
      platform: "",
      label: "Unknown",
      isBot: false,
      deviceFormFactor: "unknown",
    };
  }

  // 1. Bot check — bots get no platform suffix
  for (const [pattern, name] of BOT_PATTERNS) {
    if (pattern.test(userAgent)) {
      return { browser: name, platform: "", label: name, isBot: true, deviceFormFactor: "bot" };
    }
  }

  // 2. Browser + platform + device form factor
  const browser = detectBrowser(userAgent);
  const platform = detectPlatform(userAgent);
  const label = platform ? `${browser} (${platform})` : browser;
  const deviceFormFactor = inferUserAgentDeviceFormFactor(userAgent);

  return { browser, platform, label, isBot: false, deviceFormFactor };
}
