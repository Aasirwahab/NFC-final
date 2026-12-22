import 'server-only';
import { readMany } from '@/lib/db/read';
import { getBusinessProfile, getProfile, parseNiches } from '@/lib/db/rep';
import { serviceClient } from '@/lib/db/service';
import { loadShowcase } from '@/lib/db/showcase';
import { portfolioSections } from '@/lib/rep/portfolio';

export async function loadPortfolio(userId: string) {
  const db = serviceClient();
  const [profile, business, knowledge, playbook, showcase] = await Promise.all([
    getProfile(userId),
    getBusinessProfile(userId),
    db.from('knowledge_base').select('topic, content, source').eq('user_id', userId),
    db
      .from('playbook_entries')
      .select('id, problem, why, checks, resource_url')
      .eq('user_id', userId)
      .order('created_at'),
    loadShowcase(userId),
  ]);

  const rows = readMany('rep portfolio knowledge read', knowledge);
  const playbookRows = readMany('rep portfolio playbook read', playbook);
  const entries = Object.fromEntries(
    rows.filter(({ source }) => source === 'manual').map(({ topic, content }) => [topic, content]),
  );
  const sections = portfolioSections({
    profile,
    business,
    knowledge: rows,
    showcase,
    playbook: playbookRows,
  });
  return {
    profile,
    business,
    knowledge: rows,
    entries,
    playbook: playbookRows,
    showcase,
    sections,
  };
}

export async function loadTopicSuggestions(userId: string, playbook: { problem: string }[]) {
  const { data } = await serviceClient().from('events').select('niches').eq('user_id', userId);
  const existing = new Set(playbook.map(({ problem }) => problem.trim().toLowerCase()));
  return [
    ...new Set(
      (data ?? []).flatMap(({ niches }) => parseNiches(niches).flatMap(({ problems }) => problems)),
    ),
  ].filter((problem) => !existing.has(problem.trim().toLowerCase()));
}
