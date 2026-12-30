/**
 * Traffic-source classification for the Activity Replay: turns the params on a `session_started`
 * event (referrer hostname, UTM tags, and the two signals below) into an acquisition channel plus,
 * where we can tell, which platform sent the visit.
 *
 * Pure and dependency-free so the same tables drive the backoffice classifier, the app-bundle
 * capture (session-attribution.ts) and the static-page inline script.
 *
 * Why this exists: the old classifier substring-matched the whole hostname against one regex, so
 * `t\.co` and `x\.com` matched talent.com, microsoft.com and dropbox.com (counted as Social),
 * youtube.com/fb.com/m.me were missed, Gmail counted as Search, and every social app that strips
 * the referrer (Instagram, Facebook, LinkedIn, TikTok in-app browsers) landed in "Direct".
 *
 * Signals, strongest first:
 *   1. UTM tags (utm_medium, then utm_source).
 *   2. The referrer hostname, matched by domain label / suffix (never by substring).
 *   3. `in_app_browser`: the user agent says the page was opened inside a social app's browser.
 *      Those browsers often send no referrer at all, so this recovers "Direct" visits.
 *   4. `click_id_param`: the NAME (never the value) of a platform click id on the landing URL,
 *      e.g. fbclid. Ambiguous for Meta (Facebook and Instagram both add it), so it is labelled
 *      "Meta" unless the in-app browser says which app.
 *
 * AI assistants are their own `ai` channel (TEC-750) and are checked before everything else: the
 * JobCrawls connector's `ref=connector`, an AI host as referrer, or an AI host as utm_source
 * (ChatGPT tags its links `utm_source=chatgpt.com` with no medium, which used to read as a
 * campaign, and gemini.google.com used to read as Google search).
 */

export type Channel = 'direct' | 'search' | 'social' | 'referral' | 'email' | 'paid' | 'campaign' | 'ai';

/** How we know: lets the UI mark inferred sources differently from a real referrer. */
export type SourceBasis = 'utm' | 'referrer' | 'in_app_browser' | 'click_id' | 'ref';

export type TrafficSource = {
  channel: Channel;
  /** Platform label (e.g. "Facebook"), when identifiable: the second tier under a channel. Set for
   * social and AI, the search engine for search ("Google"), the referring site for referral
   * ("duunitori.fi"), and for paid/campaign when the UTM source names one. */
  platform: string | null;
  basis: SourceBasis | null;
};

type SocialPlatformDef = {
  label: string;
  /** Any hostname label equal to one of these matches (facebook.com, l.facebook.com, facebook.fi). */
  brandLabels?: string[];
  /** Whole domains (exact or subdomain), for short-link hosts whose labels are not the brand. */
  domains?: string[];
  /** Android referrer "hosts" (android-app://<package>/). */
  apps?: string[];
  /** Normalised utm_source values. */
  utm?: string[];
  /** Click-id query param names that identify this platform. */
  clickIds?: string[];
  /** User-agent regex source that identifies this platform's in-app browser. */
  inAppUa?: string;
};

const SOCIAL_PLATFORMS: SocialPlatformDef[] = [
  {
    label: 'Instagram',
    brandLabels: ['instagram'],
    apps: ['com.instagram.android'],
    utm: ['instagram', 'ig'],
    clickIds: ['igshid'],
    inAppUa: 'Instagram',
  },
  {
    label: 'Facebook',
    brandLabels: ['facebook', 'messenger'],
    domains: ['fb.com', 'fb.me', 'fb.watch', 'm.me'],
    apps: ['com.facebook.katana', 'com.facebook.orca', 'com.facebook.lite'],
    utm: ['facebook', 'fb', 'meta'],
    inAppUa: 'FBAN|FBAV|FB_IAB|FBIOS',
  },
  {
    label: 'LinkedIn',
    brandLabels: ['linkedin'],
    domains: ['lnkd.in'],
    apps: ['com.linkedin.android'],
    utm: ['linkedin', 'li', 'lnkd.in'],
    clickIds: ['li_fat_id'],
    inAppUa: 'LinkedInApp',
  },
  {
    label: 'X (Twitter)',
    brandLabels: ['twitter'],
    domains: ['x.com', 't.co'],
    apps: ['com.twitter.android'],
    utm: ['twitter', 'x', 't.co'],
    clickIds: ['twclid'],
  },
  {
    label: 'Reddit',
    brandLabels: ['reddit'],
    domains: ['redd.it'],
    apps: ['com.reddit.frontpage'],
    utm: ['reddit'],
    clickIds: ['rdt_cid'],
  },
  {
    label: 'TikTok',
    brandLabels: ['tiktok'],
    apps: ['com.zhiliaoapp.musically', 'com.ss.android.ugc.trill'],
    utm: ['tiktok'],
    clickIds: ['ttclid'],
    inAppUa: 'musical_ly|BytedanceWebview|TikTok',
  },
  { label: 'YouTube', brandLabels: ['youtube'], domains: ['youtu.be'], utm: ['youtube', 'yt'] },
  { label: 'WhatsApp', brandLabels: ['whatsapp'], domains: ['wa.me'], apps: ['com.whatsapp'], utm: ['whatsapp'] },
  {
    label: 'Telegram',
    brandLabels: ['telegram'],
    domains: ['t.me', 'telegram.me', 'telegram.org'],
    apps: ['org.telegram.messenger'],
    utm: ['telegram'],
  },
  { label: 'Pinterest', brandLabels: ['pinterest'], domains: ['pin.it'], utm: ['pinterest'], inAppUa: 'Pinterest' },
  { label: 'Snapchat', brandLabels: ['snapchat'], apps: ['com.snapchat.android'], utm: ['snapchat'], inAppUa: 'Snapchat' },
  { label: 'Threads', brandLabels: ['threads'], utm: ['threads'] },
  { label: 'Bluesky', brandLabels: ['bsky', 'bluesky'], utm: ['bluesky', 'bsky'] },
  { label: 'Mastodon', brandLabels: ['mastodon'], utm: ['mastodon'] },
  { label: 'Discord', brandLabels: ['discord', 'discordapp'], apps: ['com.discord'], utm: ['discord'] },
  { label: 'Slack', brandLabels: ['slack'], utm: ['slack'] },
  { label: 'VK', brandLabels: ['vk', 'vkontakte'], apps: ['com.vkontakte.android'], utm: ['vk', 'vkontakte'] },
  {
    // The new Teams client (2024 on) sends its static.microsoft / cloud.microsoft hosts, not
    // teams.microsoft.com. Whole domains only: a "teams" label would match unrelated sites.
    label: 'Microsoft Teams',
    domains: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft', 'teams.public.onecdn.static.microsoft'],
    apps: ['com.microsoft.teams'],
    utm: ['teams', 'microsoft_teams', 'msteams'],
  },
];

/** AI assistants whose answers link to us. Whole domains, matched exactly or as a subdomain. */
const AI_PLATFORMS: ReadonlyArray<{ label: string; domains: string[] }> = [
  { label: 'ChatGPT', domains: ['chatgpt.com', 'chat.openai.com'] },
  { label: 'Claude', domains: ['claude.ai'] },
  { label: 'Perplexity', domains: ['perplexity.ai'] },
  { label: 'Copilot', domains: ['copilot.microsoft.com'] },
  { label: 'Gemini', domains: ['gemini.google.com'] },
  { label: 'Qwen', domains: ['qwen.ai'] },
  // DuckDuckGo's AI chat lives on its own domain; plain duckduckgo.com stays search.
  { label: 'DuckDuckGo AI', domains: ['duck.ai'] },
  { label: 'Mistral Le Chat', domains: ['chat.mistral.ai'] },
  { label: 'DeepSeek', domains: ['chat.deepseek.com'] },
  { label: 'Grok', domains: ['grok.com'] },
  { label: 'Meta AI', domains: ['meta.ai'] },
];

/** Link-in-bio tools: the visit is social, and the bio's platform is only known via the in-app UA. */
const LINK_IN_BIO_DOMAINS = ['linktr.ee', 'beacons.ai', 'bio.link', 'lnk.bio', 'campsite.bio', 'linkin.bio', 'taplink.cc'];

const EMAIL_DOMAINS = [
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'mail.proton.me',
  'mail.aol.com',
  'com.google.android.gm',
  'com.microsoft.office.outlook',
];

/**
 * Search engines whose brand is not a safe hostname label (brave.com is also the browser's site,
 * t-online.de is a news portal), matched as whole domains: exact or subdomain.
 */
const SEARCH_DOMAINS: ReadonlyArray<{ label: string; domains: string[] }> = [
  { label: 'Brave Search', domains: ['search.brave.com'] },
  { label: 'PrivacyWall', domains: ['privacywall.org'] },
  { label: 'T-Online', domains: ['suche.t-online.de'] },
  { label: 'AOL', domains: ['search.aol.com'] },
  { label: 'Swisscows', domains: ['swisscows.com'] },
  { label: 'Mojeek', domains: ['mojeek.com'] },
  { label: 'Presearch', domains: ['presearch.com'] },
  { label: 'Ask', domains: ['ask.com'] },
];

function searchDomainFor(host: string): { label: string } | null {
  return SEARCH_DOMAINS.find((s) => s.domains.some((d) => hostMatchesDomain(host, d))) ?? null;
}

const SEARCH_BRANDS = ['google', 'bing', 'duckduckgo', 'yahoo', 'yandex', 'ecosia', 'baidu', 'qwant', 'startpage', 'kagi', 'seznam', 'naver'];
/** google.* subdomains that are products, not search. */
const GOOGLE_NON_SEARCH_PREFIX = /^(mail|docs|drive|sites|meet|calendar|classroom|forms|slides|sheets|chat|accounts|myaccount)\./;
/** Google's own internal hosts (ucs-widget.corp.google.com): Google staff tools, not a search. */
const GOOGLE_CORP = /\.corp\.google\./;
const SEARCH_APPS = ['com.google.android.googlequicksearchbox', 'com.google.android.apps.searchlite'];

/** utm_medium / utm_source signals (unchanged semantics from the old backoffice classifier). */
const EMAIL_MEDIUM_RE = /email|newsletter|mail/i;
const EMAIL_SOURCE_RE = /newsletter|mailchimp|brevo|sendinblue|mailerlite|klaviyo|hubspot|campaign_monitor/i;
const PAID_MEDIUM_RE = /cpc|ppc|cpm|paid|display|retarget|remarket|affiliate/i;
const SOCIAL_MEDIUM_RE = /social/i;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;

/** Data the capture side needs, exported so the static inline script can embed the same tables. */
export const IN_APP_UA_TOKENS: ReadonlyArray<readonly [regexSource: string, name: string]> = SOCIAL_PLATFORMS.filter(
  (p) => p.inAppUa,
).map((p) => [p.inAppUa as string, p.label.toLowerCase()] as const);

/**
 * Search ad click ids: Google Ads auto-tagging (gclid, and gbraid/wbraid on iOS) and Microsoft
 * Advertising (msclkid). An ad click arrives with the search engine as its referrer, so without
 * this it read as organic search.
 */
const AD_CLICK_IDS: Readonly<Record<string, string>> = {
  gclid: 'Google Ads',
  gbraid: 'Google Ads',
  wbraid: 'Google Ads',
  msclkid: 'Microsoft Ads',
};

/** Order matters: ad click ids first, igshid (Instagram-specific) before fbclid (Meta, both apps). */
export const CLICK_ID_PARAMS: readonly string[] = [
  ...Object.keys(AD_CLICK_IDS),
  ...SOCIAL_PLATFORMS.flatMap((p) => p.clickIds ?? []),
  'fbclid',
];

/** The ad platform a paid utm_source names, for sources that are a search engine rather than a social site. */
function adPlatformForUtmSource(source: string): string | null {
  if (/^(google|adwords|google_?ads)$/.test(source)) return 'Google Ads';
  if (/^(bing|microsoft|microsoft_?ads)$/.test(source)) return 'Microsoft Ads';
  return null;
}

const META_CLICK_ID = 'fbclid';
const META_LABEL = 'Meta';

function normaliseHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^www\./, '');
}

function hostMatchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Hosts a visitor comes back from in the middle of a visit, never hosts that send one: our own
 * domain (the apex, and the Auth0 tenant) and the sign-in providers
 * behind it (Google, Apple, Auth0's own tenant domain). A return from sign-in used to count as a
 * "referral" arrival from accounts.google.com or the Auth0 tenant, replacing the visit's real
 * source. Treated like a same-site referrer, i.e. as no referrer at all.
 */
export const SIGN_IN_AND_OWN_DOMAINS: readonly string[] = ['ashtonspina.com', 'accounts.google.com', 'appleid.apple.com', 'auth0.com'];

/** True for our own hosts and the sign-in hosts a visitor returns from (SIGN_IN_AND_OWN_DOMAINS). */
export function isSignInOrOwnHost(rawHost: string | null | undefined): boolean {
  const host = rawHost ? normaliseHost(rawHost) : '';
  return Boolean(host) && SIGN_IN_AND_OWN_DOMAINS.some((d) => hostMatchesDomain(host, d));
}

function aiPlatformForHost(rawHost: string): { label: string } | null {
  const host = normaliseHost(rawHost);
  if (!host) return null;
  return AI_PLATFORMS.find((p) => p.domains.some((d) => hostMatchesDomain(host, d))) ?? null;
}

function platformForHost(rawHost: string): SocialPlatformDef | null {
  const host = normaliseHost(rawHost);
  if (!host) return null;
  const labels = host.split('.');
  for (const p of SOCIAL_PLATFORMS) {
    if (p.apps?.includes(host)) return p;
    if (p.domains?.some((d) => hostMatchesDomain(host, d))) return p;
    if (p.brandLabels?.some((b) => labels.includes(b))) return p;
  }
  return null;
}

function platformForUtmSource(rawSource: string): SocialPlatformDef | null {
  const source = normaliseHost(rawSource);
  if (!source) return null;
  return SOCIAL_PLATFORMS.find((p) => p.utm?.includes(source)) ?? platformForHost(source);
}

function isEmailHost(host: string): boolean {
  return EMAIL_DOMAINS.some((d) => hostMatchesDomain(host, d));
}

function isSearchHost(host: string): boolean {
  if (SEARCH_APPS.includes(host) || searchDomainFor(host)) return true;
  const labels = host.split('.');
  if (labels.includes('google') && (GOOGLE_NON_SEARCH_PREFIX.test(host) || GOOGLE_CORP.test(host))) return false;
  return SEARCH_BRANDS.some((b) => labels.includes(b)) || labels.some((l) => l.startsWith('searx'));
}

/** Each search brand's name as people write it. */
const SEARCH_BRAND_LABELS: Record<string, string> = {
  google: 'Google',
  bing: 'Bing',
  duckduckgo: 'DuckDuckGo',
  yahoo: 'Yahoo',
  yandex: 'Yandex',
  ecosia: 'Ecosia',
  baidu: 'Baidu',
  qwant: 'Qwant',
  startpage: 'Startpage',
  kagi: 'Kagi',
  seznam: 'Seznam',
  naver: 'Naver',
};

/** Which search engine a search host belongs to (the second tier under "search"). */
function searchEngineLabel(host: string): string {
  if (SEARCH_APPS.includes(host)) return 'Google';
  const domain = searchDomainFor(host);
  if (domain) return domain.label;
  const labels = host.split('.');
  const brand = SEARCH_BRANDS.find((b) => labels.includes(b));
  if (brand) return SEARCH_BRAND_LABELS[brand] ?? brand;
  return labels.some((l) => l.startsWith('searx')) ? 'SearXNG' : host;
}

function isLinkInBioHost(host: string): boolean {
  return LINK_IN_BIO_DOMAINS.some((d) => hostMatchesDomain(host, d));
}

/** The platform an in-app-browser name (from IN_APP_UA_TOKENS) refers to. */
function platformForInApp(name: string | undefined): SocialPlatformDef | null {
  if (!name) return null;
  return SOCIAL_PLATFORMS.find((p) => p.label.toLowerCase() === name.toLowerCase()) ?? null;
}

function platformForClickId(param: string | undefined): { label: string } | null {
  if (!param) return null;
  const lower = param.toLowerCase();
  if (lower === META_CLICK_ID) return { label: META_LABEL };
  return SOCIAL_PLATFORMS.find((p) => p.clickIds?.includes(lower)) ?? null;
}

/**
 * Detects an in-app browser from a user-agent string. Returns the platform's lowercase name
 * (matches IN_APP_UA_TOKENS) or null. Instagram is listed before Facebook because Instagram's UA
 * can also carry FB tokens.
 */
export function detectInAppBrowser(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  for (const [source, name] of IN_APP_UA_TOKENS) {
    if (new RegExp(source, 'i').test(userAgent)) return name;
  }
  return null;
}

/** Name of the first platform click-id param on the query string, or null. Never returns values. */
export function detectClickIdParam(search: URLSearchParams): string | null {
  for (const name of CLICK_ID_PARAMS) {
    if (search.get(name)) return name;
  }
  return null;
}

/** One second-tier source as summaries key it: `channel/platform`, `none` when the platform is unknown. */
export function trafficSourceKey(channel: string, platform: string | null | undefined): string {
  return `${channel}/${platform ?? 'none'}`;
}

export function classifyTrafficSource(params?: Record<string, unknown>): TrafficSource {
  const value = (k: string): string => {
    const v = params?.[k];
    return typeof v === 'string' ? v.trim().toLowerCase() : '';
  };
  const medium = value('utm_medium');
  const source = value('utm_source');
  // Sessions recorded before the capture side dropped sign-in returns still carry them.
  const referrer = isSignInOrOwnHost(value('referrer_host')) ? '' : value('referrer_host');
  const inApp = platformForInApp(value('in_app_browser'));
  const clickId = platformForClickId(value('click_id_param'));
  const hasUtm = UTM_KEYS.some((k) => value(k).length > 0);

  
  const aiFromUtm = source ? aiPlatformForHost(source) : null;
  if (aiFromUtm) return { channel: 'ai', platform: aiFromUtm.label, basis: 'utm' };
  const aiFromReferrer = referrer ? aiPlatformForHost(referrer) : null;
  if (aiFromReferrer) return { channel: 'ai', platform: aiFromReferrer.label, basis: 'referrer' };

  if (hasUtm) {
    const utmPlatform = source ? platformForUtmSource(source) : null;
    const platform = utmPlatform?.label ?? null;
    // Medium is the strongest "how" signal; source is the fallback when medium is absent.
    if (EMAIL_MEDIUM_RE.test(medium)) return { channel: 'email', platform: null, basis: 'utm' };
    if (PAID_MEDIUM_RE.test(medium)) return { channel: 'paid', platform: platform ?? adPlatformForUtmSource(source), basis: 'utm' };
    if (SOCIAL_MEDIUM_RE.test(medium)) return { channel: 'social', platform, basis: 'utm' };
    if (!medium && EMAIL_SOURCE_RE.test(source)) return { channel: 'email', platform: null, basis: 'utm' };
    if (!medium && utmPlatform) return { channel: 'social', platform, basis: 'utm' };
    // Tagged, but not a recognisable medium: surface it honestly instead of claiming it's a campaign.
    return { channel: 'campaign', platform, basis: 'utm' };
  }

  const adPlatform = AD_CLICK_IDS[value('click_id_param')];
  if (adPlatform) return { channel: 'paid', platform: adPlatform, basis: 'click_id' };

  if (referrer) {
    const host = normaliseHost(referrer);
    if (isEmailHost(host)) return { channel: 'email', platform: null, basis: 'referrer' };
    if (isSearchHost(host)) return { channel: 'search', platform: searchEngineLabel(host), basis: 'referrer' };
    const social = platformForHost(host);
    if (social) return { channel: 'social', platform: social.label, basis: 'referrer' };
    // A bio-link hop hides the origin; the in-app browser (if any) says which app the bio was in.
    if (isLinkInBioHost(host)) {
      return { channel: 'social', platform: inApp?.label ?? 'Link in bio', basis: inApp ? 'in_app_browser' : 'referrer' };
    }
    // Some other site, but opened inside a social app's browser: the app is the real origin.
    if (inApp) return { channel: 'social', platform: inApp.label, basis: 'in_app_browser' };
    // The referring site itself is the second tier under "referral" (since 2026-10-27).
    return { channel: 'referral', platform: host, basis: 'referrer' };
  }

  // No referrer: what used to be lumped into "Direct". Recover the ones we can identify.
  if (inApp) return { channel: 'social', platform: inApp.label, basis: 'in_app_browser' };
  if (clickId) return { channel: 'social', platform: clickId.label, basis: 'click_id' };
  return { channel: 'direct', platform: null, basis: null };
}
