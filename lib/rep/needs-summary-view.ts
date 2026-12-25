export const needsSummaryMaxLength = 240;
export const needsSummaryLines = ['asked', 'worry', 'next'] as const;
export type NeedsSummaryLine = (typeof needsSummaryLines)[number];

export type NeedsSummaryView = {
  lines: {
    id: NeedsSummaryLine;
    label: string;
    text: string;
    source: string;
    own?: true;
    guess?: true;
  }[];
  kept: number | null;
  version: string | null;
};
