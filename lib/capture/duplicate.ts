import { isUuid } from '@/lib/domain/ids';

export type CaptureDuplicate = { id: string; name: string };

export function captureDuplicate(data: unknown): CaptureDuplicate | null {
  if (!data || typeof data !== 'object' || !('duplicate' in data)) return null;
  const match = data.duplicate;
  return match &&
    typeof match === 'object' &&
    'id' in match &&
    typeof match.id === 'string' &&
    isUuid(match.id) &&
    'name' in match &&
    typeof match.name === 'string'
    ? { id: match.id, name: match.name }
    : null;
}
