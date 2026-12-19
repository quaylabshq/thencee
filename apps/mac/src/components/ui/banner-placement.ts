import { useEffect, useState } from "react";
import type { BannerAction } from "./banner.js";

export type BannerPlacement = "gap" | "push" | "float";

// The placement is still an open design choice. The development preview tries each one with
// ?banner=gap|push|float, and ?warning shows a sample warning that a preview-banner event toggles.
const query = new URLSearchParams(globalThis.location?.search ?? "");
const preview = import.meta.env?.DEV ? query.get("banner") : null;

export const bannerPlacement: BannerPlacement =
  preview === "push" || preview === "float" ? preview : "gap";

/** Class for a page's banner slot in the chosen placement. */
export const bannerSlotClass =
  bannerPlacement === "gap"
    ? "th-page__banner"
    : `th-page__banner th-page__banner--${bannerPlacement}`;

/** Development preview only: a sample sync warning for judging the placement. */
export function usePreviewWarning(): {
  text: string;
  action: BannerAction;
} | null {
  const [shown, setShown] = useState(preview !== null && query.has("warning"));
  useEffect(() => {
    if (preview === null) return;
    const toggle = (event: Event) =>
      setShown(Boolean((event as CustomEvent<boolean>).detail));
    window.addEventListener("preview-banner", toggle);
    return () => window.removeEventListener("preview-banner", toggle);
  }, []);
  return shown
    ? {
        text: "Sync paused on this Mac. 3 memories are waiting to upload.",
        action: { label: "Retry", onClick: () => setShown(false) },
      }
    : null;
}
