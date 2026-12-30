/** The privacy page's text. Keep it true: it describes utils/analytics, utils/replay and cdk/lib/observability.ts. */
export type PrivacyItem = { lead?: string; text: string };
export type PrivacySection = { title: string; items: PrivacyItem[] };

export const PRIVACY_UPDATED = "30 December 2026";

export const PRIVACY_SECTIONS: PrivacySection[] = [
  {
    title: "Who is responsible",
    items: [{ text: "TechTactics Oy, business ID 3339498-2, Näkinkuja 4 A 22, 00530 Helsinki, Finland, runs this site." }],
  },
  {
    title: "What we collect",
    items: [
      {
        lead: "Usage statistics, only if you allow them.",
        text: "We keep our own record of the pages you open and for how long, the site that sent you and campaign tags (never the full address), clicks on contact links, page speed, and your country when we can tell it, device type and browser. It is linked to two random ids in cookies, one for the visit and one for the browser. It is kept for 13 months.",
      },
      {
        lead: "Recordings of visits, only if you allow statistics.",
        text: "The same choice lets us record how a visit went: the page as you saw it, and your scrolling, mouse movements, taps and page changes. Everything you type is replaced before it leaves your browser. We also note clicks that did nothing, repeated clicks and clicks followed by an error. Recordings are deleted after 30 days.",
      },
      {
        lead: "How the cookie question is answered.",
        text: "Whatever you choose, we add one to a daily count when the question is shown to someone who uses the page, and when it is answered. Only the totals per day are kept, with no cookie and no id.",
      },
      {
        lead: "Server logs.",
        text: "Whatever you choose, our content network logs each request: the time, the page or file, the page that linked to it, the browser's name and version, the country and the result. The log has no IP address and no cookie. We use it to count arrivals and to tell people from automated traffic. It is deleted after 14 days and only daily totals are kept.",
      },
      {
        lead: "Error reports.",
        text: "When something breaks, we receive a technical report: the error and where in our code it happened, the page, the browser and device type, and the steps just before it. If you allowed statistics, the visit id is added. Reports are kept for up to 90 days.",
      },
      { lead: "Email.", text: "If you write to us, we use your address and message to answer you." },
    ],
  },
  {
    title: "Why we may use it",
    items: [
      { lead: "Your consent:", text: "usage statistics and recordings. You can withdraw it at any time below." },
      { lead: "Our legitimate interests:", text: "keeping the site working and secure (error reports, server logs), counting cookie answers without ids, and answering email." },
    ],
  },
  {
    title: "Who else handles it",
    items: [
      { lead: "Amazon Web Services", text: "hosts the site and everything above in Frankfurt, Germany." },
      { lead: "Google", text: "serves the site's fonts, so Google receives your IP address when a page loads them." },
      { text: "We do not sell your data, use it for ads or share it with analytics companies. Where a provider handles data outside the EU, that relies on the EU–US Data Privacy Framework or the European Commission's standard contractual clauses." },
    ],
  },
  {
    title: "Your rights",
    items: [
      { text: "You can ask for a copy of your data, ask us to correct or delete it, object to its use or restrict it. Write to the address below and we reply within one month. We have no names or accounts, so to find your statistics we need the ids from your cookies." },
      { text: "If you are unhappy with how we handle your data, you can complain to your data protection authority. In Finland that is the Office of the Data Protection Ombudsman (tietosuoja.fi)." },
    ],
  },
];

export const COOKIES: { name: string; purpose: string; kept: string }[] = [
  { name: "as_consent", purpose: "Remembers your answer to the cookie question", kept: "180 days" },
  { name: "theme", purpose: "Remembers light or dark mode", kept: "5 years" },
  { name: "as_sid", purpose: "An id for this visit, only if you allow statistics", kept: "Until the browser closes" },
  { name: "as_aid", purpose: "An id for this browser, only if you allow statistics", kept: "One year" },
];
