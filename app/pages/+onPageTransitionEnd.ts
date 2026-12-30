import type { OnPageTransitionEndAsync } from "vike/types";
import { addErrorBreadcrumb } from "../utils/errors/error-reporter";
import { trackClientNavigation } from "../utils/analytics/page-tracking";

export const onPageTransitionEnd: OnPageTransitionEndAsync = async () => {
  document.querySelector("body")?.classList.remove("page-is-transitioning");
  try {
    addErrorBreadcrumb({ category: "navigation", message: `navigate ${window.location.pathname}` });
    trackClientNavigation();
  } catch {
    // Analytics must never break navigation.
  }
};
