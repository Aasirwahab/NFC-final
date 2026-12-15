import { BLICK, labelBox, sheetCount } from '@/lib/cards/label-sheet';

export type BlickLabel = { code: string; shown: string; svg: string };

/**
 * Blick RS236511 sheets (A4, 65 labels). Each label: QR on the left (square, fills the
 * label height), the card number large on the right. Cut the number off or leave it; it
 * names the card that was scanned. `calibrate` prints only the outlines for a plain-paper
 * test against a real sheet.
 */
export function BlickSheets({
  labels,
  calibrate,
  dx,
  dy,
  showNumber,
  qrMm,
}: {
  labels: BlickLabel[];
  calibrate: boolean;
  dx: number;
  dy: number;
  showNumber: boolean;
  qrMm: number;
}) {
  const total = calibrate ? 65 : labels.length;
  const sheets = sheetCount(total);
  // With the number under it the QR gets 15.5 mm; QR only can use up to 19.2 mm.
  const qr = Math.min(qrMm, showNumber ? 15.5 : BLICK.labelHeight - 2);
  return (
    <div className="blick-root">
      <style>{`
        @page { size: A4; margin: 0; }
        @media print {
          body * { visibility: hidden; }
          .blick-root, .blick-root * { visibility: visible; }
          .blick-root { position: absolute; left: 0; top: 0; }
          .blick-page { break-after: page; box-shadow: none !important; margin: 0 !important; }
        }
        .blick-page { position: relative; width: ${BLICK.pageWidth}mm; height: ${BLICK.pageHeight}mm; background: #fff; margin: 12px 0; box-shadow: 0 0 0 1px #ccc; overflow: hidden; }
        .blick-label { position: absolute; width: ${BLICK.labelWidth}mm; height: ${BLICK.labelHeight}mm; display: flex; align-items: center; box-sizing: border-box; }
        .blick-outline { outline: 0.2mm solid #999; }
      `}</style>
      {Array.from({ length: sheets }, (_, s) => (
        <div key={s} className="blick-page">
          {Array.from({ length: 65 }, (_, slot) => {
            const index = s * 65 + slot;
            const label = calibrate ? null : labels[index];
            if (!calibrate && !label) return null;
            const box = labelBox(index, dx, dy);
            return (
              <div
                key={slot}
                className={`blick-label${calibrate ? 'blick-outline' : ''}`}
                style={{
                  left: `${box.left}mm`,
                  top: `${box.top}mm`,
                  justifyContent: 'flex-start',
                }}
              >
                {label ? (
                  <>
                    <div
                      style={{
                        width: `${BLICK.labelHeight}mm`,
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.6mm',
                      }}
                    >
                      <div
                        style={{
                          width: `${qr}mm`,
                          height: `${qr}mm`,
                          color: '#000',
                          shapeRendering: 'crispEdges',
                        }}
                        dangerouslySetInnerHTML={{ __html: label.svg }}
                      />
                      {showNumber ? (
                        <div
                          style={{
                            fontFamily: 'ui-monospace, Menlo, monospace',
                            fontWeight: 700,
                            fontSize: '7pt',
                            lineHeight: 1,
                            letterSpacing: '0.04em',
                            color: '#e8590c',
                            printColorAdjust: 'exact',
                            WebkitPrintColorAdjust: 'exact',
                          }}
                        >
                          {label.shown}
                        </div>
                      ) : null}
                    </div>
                    <div
                      aria-hidden
                      style={{
                        position: 'absolute',
                        left: `${BLICK.labelHeight}mm`,
                        top: '1.5mm',
                        height: `${BLICK.labelHeight - 3}mm`,
                        borderLeft: '0.25mm dashed #e8590c',
                      }}
                    />
                  </>
                ) : (
                  <div
                    style={{ width: '100%', textAlign: 'center', fontSize: '7pt', color: '#999' }}
                  >
                    {slot + 1}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
