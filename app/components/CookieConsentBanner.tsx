import { useEffect, useRef, useState } from "react";
import {
  CONSENT_OPEN_EVENT,
  isConsentChoiceCurrent,
  readConsentFromBrowser,
  saveConsentInBrowser,
} from "../utils/consent/consent.js";
import { track } from "../utils/analytics/track.js";
import { isVisitEntryLoad, onFirstActivity, sendConsentTally } from "../utils/analytics/consent-tally.js";
import { ConsentCard } from "./ConsentCard.js";

/**
 * Asks once whether visits may be counted and recorded, and again when the policy version moves on
 * or a "Cookie settings" link reopens it. Nothing optional runs before a yes.
 */
export function CookieConsentBanner() {
  // Decided after hydration: the server cannot know the cookie of a cached page.
  const [open, setOpen] = useState(false);
  // Opened by itself, not from "Cookie settings": only those asks go into the anonymous count.
  const firstAsk = useRef(false);

  useEffect(() => {
    let stop = () => {};
    if (!isConsentChoiceCurrent(readConsentFromBrowser())) {
      firstAsk.current = true;
      setOpen(true);
      // Counted once the visitor does something: most loads that never do are not people.
      if (isVisitEntryLoad()) stop = onFirstActivity(() => sendConsentTally("shown"));
    }
    const reopen = () => setOpen(true);
    document.addEventListener(CONSENT_OPEN_EVENT, reopen);
    return () => {
      stop();
      document.removeEventListener(CONSENT_OPEN_EVENT, reopen);
    };
  }, []);

  if (!open) return null;

  const choose = (analytics: boolean) => {
    if (firstAsk.current) {
      // An answer without a tap or key (a screen reader's click) is activity too.
      if (isVisitEntryLoad()) sendConsentTally("shown");
      sendConsentTally(analytics ? "allow" : "decline");
    }
    firstAsk.current = false;
    saveConsentInBrowser(analytics);
    // Sent only after a yes: track() checks the cookie that was just written.
    track("consent_choice", { analytics });
    setOpen(false);
  };

  return <ConsentCard onChoose={choose} />;
}
