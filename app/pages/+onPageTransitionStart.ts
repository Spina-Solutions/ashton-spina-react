import type { OnPageTransitionStartAsync } from "vike/types";
import { REPLAY_PAGE_TRANSITION_EVENT } from "../utils/replay/replay-config";

export const onPageTransitionStart: OnPageTransitionStartAsync = async (pageContext) => {
  // Lets the recorder stop before a page that is never recorded renders.
  window.dispatchEvent(new CustomEvent(REPLAY_PAGE_TRANSITION_EVENT, { detail: { url: pageContext.urlPathname } }));
  document.querySelector("body")?.classList.add("page-is-transitioning");
};
