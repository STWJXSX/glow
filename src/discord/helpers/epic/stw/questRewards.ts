import { readFileSync } from 'node:fs';

interface RewardRow {
  QuestTemplateId: string;
  TemplateId: string;
  Quantity: number;
  Hidden?: boolean;
}

function readRewards() {
  const file = new URL('../../data/maps/QuestRewards.json', import.meta.url);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const rows: Record<string, RewardRow> = raw[0]?.Rows ?? raw.Rows ?? {};
  const index = new Map<string, { templateId: string; quantity: number }[]>();
  for (const row of Object.values(rows)) {
    if (!row.QuestTemplateId || !row.TemplateId || row.Hidden) continue;
    const key = row.QuestTemplateId.toLowerCase();
    const rewards = index.get(key) ?? [];
    rewards.push({ templateId: row.TemplateId, quantity: row.Quantity || 1 });
    index.set(key, rewards);
  }
  return index;
}

export const rewardsIndex = readRewards();
