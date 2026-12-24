/** Open inside the user gesture and check the return value before recording a hand-off. */
export function openContactTab(href: string): boolean {
  const popup = window.open(href, '_blank');
  if (!popup) return false;
  // Passing noopener to window.open also returns null when the tab actually opened.
  try {
    popup.opener = null;
  } catch {
    // Some app and cross-origin windows deny access after opening.
  }
  return true;
}
