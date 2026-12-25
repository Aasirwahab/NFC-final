import { z } from 'zod';
import { money } from './stand-cost';

/**
 * The event report's numbers. PURE. Each one uses the rule the rep's own screens use, so a rep's
 * Today, People and their manager's report can never disagree:
 *   Met          the leads Today and People list (public.team_live_lead)
 *   Can reach    public.team_reachable, tested against hasContact (the capture summary's rule)
 *   Followed up  followup_sent_at, as "Sent" on the event page
 *   Booked       the same statuses as isActiveBooking, including one the rep marked by hand
 */

const text = z.string().nullable();
const leadSchema = z.object({
  user_id: z.string(),
  reach: z.boolean(),
  sent: z.boolean(),
  booked: z.boolean(),
  /** The rep closed it: nobody is asked to find a contact. */
  closed: z.boolean(),
  known: z.boolean(),
  waiting: z.boolean(),
  /** The rep's saved topics, the event's own list, and whether there was anything else. */
  topics: z.array(z.string()),
  event_topics: z.array(z.string()),
  other: z.boolean(),
});
const topicSchema = z.object({ name: z.string(), count: z.number() });

/** What public.team_report_open returns. Strict: a field nobody listed here stops the page. */
export const sharedReportSchema = z.strictObject({
  name: z.string(),
  currency: z.string(),
  met: z.number(),
  reach: z.number(),
  sent: z.number(),
  booked: z.number(),
  cost_per_meeting: z.number().nullable(),
  topics: z.array(topicSchema),
});
/** What public.team_report returns. */
export const teamReportSchema = z.object({
  name: z.string(),
  stand_cost: z.number().nullable(),
  currency: z.string(),
  date: text,
  links: z.number(),
  members: z.array(
    z.object({ id: z.string(), name: text, left: z.boolean(), mailbox_off: z.boolean() }),
  ),
  leads: z.array(leadSchema),
});

type Lead = z.infer<typeof leadSchema>;
export type Numbers = { met: number; reach: number; sent: number; booked: number };
export type Topic = z.infer<typeof topicSchema>;
export type SharedReport = {
  name: string;
  numbers: Numbers;
  costPerMeeting: string | null;
  topics: Topic[];
};

export function countLeads(leads: Lead[]): Numbers {
  return {
    met: leads.length,
    reach: leads.filter((lead) => lead.reach).length,
    sent: leads.filter((lead) => lead.sent).length,
    booked: leads.filter((lead) => lead.booked).length,
  };
}

/** lib/rep/recovery.ts needsContact, from the answers the database gives. */
export const lacksContact = (lead: Pick<Lead, 'known' | 'reach' | 'closed' | 'booked'>) =>
  lead.known && !lead.reach && !lead.closed && !lead.booked;

const byCount = (a: Topic, b: Topic) => b.count - a.count || a.name.localeCompare(b.name);

/** Most asked first. Two reps' spellings of one topic count together. */
function countTopics(lists: string[][]): Topic[] {
  const counts = new Map<string, Topic>();
  for (const list of lists)
    for (const name of new Set(list)) {
      const key = name.toLowerCase();
      const topic = counts.get(key);
      if (topic) topic.count++;
      else counts.set(key, { name, count: 1 });
    }
  return [...counts.values()].sort(byCount);
}

/** Null (shown as a dash) without a cost or a booking: never 0, never infinity. */
export function costPerMeeting(cost: number | null, meetings: number, currency: string) {
  return cost && cost > 0 && meetings > 0 ? money(cost / meetings, currency) : null;
}

/** Totals, one meeting's cost and the topics the manager approved: all a shared link ever holds. */
export function sharedReport(data: z.infer<typeof sharedReportSchema>): SharedReport {
  const { name, met, reach, sent, booked } = data;
  return {
    name,
    numbers: { met, reach, sent, booked },
    costPerMeeting: costPerMeeting(data.cost_per_meeting, 1, data.currency),
    topics: [...data.topics].sort(byCount),
  };
}

export type Member = Numbers & { id: string; name: string; left: boolean };
export type TeamReport = SharedReport & {
  date: string | null;
  cost: number | null;
  currency: string;
  /** How many shared links work right now. */
  links: number;
  otherTopics: number;
  /** Reps' saved topics: the only ones a shared link may show, exactly as its reader would see them. */
  shareableTopics: Topic[];
  needs: { noContact: number; waiting: number; mailboxOff: string[] };
  members: Member[];
};

export const memberName = (name: string | null) => name?.trim() || 'No name yet';

export function teamReport(data: z.infer<typeof teamReportSchema>): TeamReport {
  const byRep = Map.groupBy(data.leads, (lead) => lead.user_id);
  const numbers = countLeads(data.leads);
  return {
    name: data.name,
    numbers,
    costPerMeeting: costPerMeeting(data.stand_cost, numbers.booked, data.currency),
    date: data.date,
    cost: data.stand_cost,
    currency: data.currency,
    links: data.links,
    topics: countTopics(data.leads.map((lead) => [...lead.topics, ...lead.event_topics])),
    shareableTopics: countTopics(data.leads.map((lead) => lead.topics)),
    otherTopics: data.leads.filter((lead) => lead.other).length,
    needs: {
      noContact: data.leads.filter(lacksContact).length,
      waiting: data.leads.filter((lead) => lead.waiting).length,
      mailboxOff: data.members
        .filter((member) => member.mailbox_off)
        .map((member) => memberName(member.name).split(/\s+/)[0]!)
        .sort((a, b) => a.localeCompare(b)),
    },
    // A to Z on purpose: this is not a ranking.
    members: data.members
      .map(({ id, name, left }) => ({
        id,
        name: memberName(name),
        left,
        ...countLeads(byRep.get(id) ?? []),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  };
}
