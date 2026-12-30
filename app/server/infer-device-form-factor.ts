import type { DeviceFormFactor } from "./device-form-factor";

/**
 * Infers phone / tablet / desktop / unknown from a non-bot User-Agent.
 * Call only after bot detection has ruled out crawlers.
 */
export function inferUserAgentDeviceFormFactor(userAgent: string): Exclude<DeviceFormFactor, "bot"> {
  const ua = userAgent.trim();
  if (!ua) return "unknown";

  if (/\biPad\b/i.test(ua)) {
    return "tablet";
  }

  if (
    /\bTablet\b(?! PC)/i.test(ua) ||
    /PlayBook|Silk\/|Kindle\/|GT-P\d|SM-T\d|(?:\bTab\b [A-Z0-9])|Nexus [79]\b|Nexus 10/i.test(ua)
  ) {
    return "tablet";
  }

  if (/iPhone|iPod\b|BlackBerry|IEMobile|webOS|Opera Mini/i.test(ua)) {
    return "phone";
  }

  if (/Android/i.test(ua)) {
    if (/Mobile/i.test(ua)) return "phone";
    return "tablet";
  }

  if (
    /Windows NT|WOW64|Win64|Macintosh|Mac OS X|CrOS|X11; (?:Linux|Ubuntu|Fedora)|Linux x86_64|FreeBSD/i.test(ua)
  ) {
    return "desktop";
  }

  return "unknown";
}
