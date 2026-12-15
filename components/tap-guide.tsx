export function TapGuide() {
  return (
    <div id="tap-guide" tabIndex={-1} className="grid scroll-mt-4 gap-2">
      <h2 className="text-ink font-semibold">Tap guide</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <h3 className="text-ink font-medium">iPhone</h3>
          <p className="text-ink-2">
            Wake the screen and hold the top edge of your iPhone against the card. Tap the banner to
            open the page. If you’re signed in to INSIGNAR in Safari, your own tap registers the
            card and opens its details.
          </p>
        </div>
        <div>
          <h3 className="text-ink font-medium">Android</h3>
          <p className="text-ink-2">
            Unlock the phone and turn on NFC in Settings if it’s off. Hold the card to the back of
            the phone, near the top or middle, then open the link that appears.
          </p>
        </div>
      </div>
      <p className="text-ink-2">
        If tapping doesn’t work, move the card away from metal, remove a thick case, or scan the
        printed QR code with the Camera app. You can also open the card using its code above.
      </p>
    </div>
  );
}
