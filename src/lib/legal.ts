// Which versions of the legal pages people are agreeing to. Use the "Last
// updated" date shown on /terms and /privacy, and change it here whenever
// either page's wording changes. Past wording is kept in git history.
export const TERMS_VERSION = "2026-07-29";
export const PRIVACY_VERSION = "2026-07-29";

// When true, a signed-in user with no record for the current versions has to
// agree before using the app. Leave off until the attorneys' final documents
// are posted, so nobody is asked to accept the drafts.
export const ASK_EXISTING_USERS = false;

// The sentence next to the agreement checkbox, worded by the attorneys. It is
// shown on screen and saved with each acceptance, so change it only here.
export const AGREEMENT_WORDING =
  "By checking this box, I acknowledge that I have read and agree to the Terms of Service and that I have read the Privacy Policy.";

export type AcceptanceSource = "signup" | "invite" | "prompt";
