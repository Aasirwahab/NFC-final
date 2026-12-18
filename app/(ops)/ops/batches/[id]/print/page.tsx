import { requireStaff } from '@/lib/auth/staff';
import QRCode from 'qrcode';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { printedCode } from '@/lib/cards/issue-batch';
import { qrUrl } from '@/lib/cards/urls';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { PrintButton } from './print-button';
import { numberedStock } from '@/lib/cards/label-sheet';
import { BlickSheets } from './blick-sheet';

export const metadata = { title: 'QR labels · Operator console' };

/**
 * The QR label sheet for one batch. Each QR carries `/c/CODE?src=qr`, the same code
 * as the NFC sticker, so a scan and a tap open the same card and only the source
 * differs. The printed code under the QR is the backup when a phone cannot scan.
 */
export default async function PrintPage({
  params,
  searchParams,
}: PageProps<'/ops/batches/[id]/print'>) {
  await requireStaff();
  const { id } = await params;
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const sheet = one(sp.sheet) === 'blick';
  const calibrate = sheet && one(sp.calibrate) === '1';
  const num = (v: string | string[] | undefined) => {
    const n = Number(one(v));
    return Number.isFinite(n) ? Math.max(-5, Math.min(5, n)) : 0;
  };
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = serviceClient();

  const { data: batch } = await db
    .from('card_batches')
    .select('id, label, user_id')
    .eq('id', id)
    .maybeSingle();
  if (!batch) notFound();

  const [{ data: cards }, { data: profile }] = await Promise.all([
    db
      .from('cards')
      .select('code, verified_at, written_at, status, screen_issued_at, prospect_details_removed')
      .eq('batch_id', id)
      .eq('user_id', batch.user_id)
      .order('verified_at', { ascending: true })
      .order('code', { ascending: true }),
    db.from('profiles').select('full_name').eq('id', batch.user_id).maybeSingle(),
  ]);

  if (!cards || !profile) throw new Error('Cannot confirm label ownership');
  const labels = await Promise.all(
    numberedStock(cards, profile.full_name).map(async (c) => ({
      code: c.code,
      number: c.number,
      svg: await QRCode.toString(qrUrl(env.NEXT_PUBLIC_APP_URL, c.code), {
        type: 'svg',
        margin: 4,
        errorCorrectionLevel: 'M',
      }),
    })),
  );

  if (sheet) {
    const base = `/ops/batches/${id}/print?sheet=blick`;
    return (
      <div>
        <div className="print:hidden">
          <Link
            href={`/ops/batches/${id}`}
            className="text-ink-3 text-[13px] underline underline-offset-2"
          >
            Back to writing
          </Link>
          <h1 className="font-display text-ink mt-2 text-2xl font-bold tracking-tight">
            Blick RS236511 sheets · {profile?.full_name ?? 'Rep'}
          </h1>
          <p className="text-ink-3 mt-1 text-[13px]">
            A4, 65 labels per sheet (38.1 × 21.2 mm). Print at 100% scale, no fit to page, margins
            none. Test on plain paper first and hold it against a real sheet. Nudge with
            &amp;dx=0.5&amp;dy=-0.5 (mm). Cut along the dashed line. Keep the numbered square.
            Numbers follow verification order within this batch. Match the offcut code to the NFC
            tag before sticking. Only available verified cards are included.
          </p>
          <p className="mt-2 flex gap-4 text-[13px] underline underline-offset-2">
            <Link href={`${base}&calibrate=1`}>Calibration page</Link>
            <Link href={base}>Real labels ({labels.length})</Link>
          </p>
          <div className="mt-3">
            {labels.length || calibrate ? <PrintButton /> : <p>No verified stock to print.</p>}
          </div>
        </div>
        <BlickSheets
          labels={labels.map((l) => ({
            code: l.code,
            shown: l.number,
            backup: printedCode(l.code),
            svg: l.svg,
          }))}
          calibrate={calibrate}
          dx={num(sp.dx)}
          dy={num(sp.dy)}
          showNumber={true}
          qrMm={17.6}
        />
      </div>
    );
  }

  return (
    <div>
      <div className="print:hidden">
        <Link
          href={`/ops/batches/${id}`}
          className="text-ink-3 text-[13px] underline underline-offset-2"
        >
          Back to writing
        </Link>
        <h1 className="font-display text-ink mt-2 text-2xl font-bold tracking-tight">
          QR labels · {profile?.full_name ?? 'Rep'}
        </h1>
        <p className="text-ink-3 mt-1 text-[13px]">
          Print at 100% scale. Each label is 35 mm square; cut and stick on the card named under it.
        </p>
        <div className="mt-3">
          <PrintButton />
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-4 print:mt-0 print:grid-cols-4 print:gap-2">
        {labels.map((l) => (
          <figure
            key={l.code}
            className="border-line flex break-inside-avoid flex-col items-center rounded-md border bg-white p-1.5 [print-color-adjust:exact]"
          >
            <div
              className="aspect-square w-full max-w-[35mm] [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: l.svg }}
            />
            <figcaption className="mt-1 font-mono text-[11px] font-semibold tracking-wider text-black">
              {l.number} · {printedCode(l.code)}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
