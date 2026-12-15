import { phoneOffLine } from '@/lib/domain/reach-by';

/** The extra lines under an "Asked to call" badge on the board, in order. */
export function askedCallLines(input: {
  bestTime: string | null;
  phoneOff: boolean;
  first: string;
}): string[] {
  return [
    ...(input.bestTime ? [`Best time: ${input.bestTime}`] : []),
    ...(input.phoneOff ? [phoneOffLine(input.first)] : []),
  ];
}
