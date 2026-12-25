/**
 * Blocks taken off the prospect page on 24 December 2026 to make it shorter. The code stays:
 * set one to true to bring it back.
 */
export const PAGE_SWITCHES = {
  /** "What would help you most?" */
  pulse: false,
  /** "Was this page useful?" */
  feedback: false,
};
export type PageSwitches = typeof PAGE_SWITCHES;

/** Restore the old note and portfolio together. */
export const LEGACY_PAGE = false;
