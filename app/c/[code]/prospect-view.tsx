import type { ComponentProps } from 'react';
import { LEGACY_PAGE } from '@/lib/landing/page-switches';
import { ProspectView as LegacyProspect } from './legacy-prospect';
import { OfferPage } from './offer-page';

export function ProspectView(props: ComponentProps<typeof LegacyProspect>) {
  return LEGACY_PAGE ? <LegacyProspect {...props} /> : <OfferPage {...props} />;
}
