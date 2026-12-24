import type { ComponentProps } from 'react';
import { LEGACY_PAGE } from '@/lib/landing/page-switches';
import { OwnerCard as LegacyOwner } from './legacy-owner';
import { OfferPage } from './offer-page';

export function OwnerCard(props: ComponentProps<typeof LegacyOwner> & { preview?: boolean }) {
  return LEGACY_PAGE ? <LegacyOwner {...props} /> : <OfferPage {...props} />;
}
