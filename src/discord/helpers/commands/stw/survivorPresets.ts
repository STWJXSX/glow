import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { callCore } from '#api/glowCore.ts';
import AutoSurvivors, { type ISurvivorSlot } from '#models/AutoSurvivors.ts';

export const MAX_PRESETS = 10;

export async function fetchSurvivorSquads(accountId: string, accessToken: string): Promise<ISurvivorSlot[]> {
  const result = await composeMCP({
    profile: 'campaign',
    operation: 'QueryProfile',
    accountId,
    accessToken,
    body: {},
  });

  const items = result.data?.profileChanges?.[0]?.profile?.items;
  if (!items) return [];

  const workers: ISurvivorSlot[] = [];

  for (const [itemId, item] of Object.entries<any>(items)) {
    if (!item.templateId?.startsWith('Worker:')) continue;

    const squadId = item.attributes?.squad_id;
    const slotIndex = item.attributes?.squad_slot_idx;

    if (!squadId || squadId === '' || slotIndex == null || slotIndex < 0) continue;

    workers.push({
      itemId,
      templateId: item.templateId,
      squadId,
      slotIndex,
    });
  }

  return workers;
}

export async function saveSurvivorPreset(discordId: string, accountId: string, presetName: string, workers: ISurvivorSlot[]) {
  let doc = await AutoSurvivors.findOne({ discordId });
  if (!doc) {
    doc = new AutoSurvivors({ discordId, accounts: new Map() });
  }

  let accountData = doc.accounts.get(accountId);
  if (!accountData) {
    accountData = {
      isActive: false,
      accountId,
      presets: new Map(),
      missionMappings: new Map(),
      createdAt: new Date(),
      lastActivity: new Date(),
    };
    doc.accounts.set(accountId, accountData);
    accountData = doc.accounts.get(accountId)!;
  }

  const isOverwrite = accountData.presets.has(presetName);
  if (!isOverwrite && accountData.presets.size >= MAX_PRESETS) {
    return null;
  }

  accountData.presets.set(presetName, {
    name: presetName,
    workers,
    savedAt: new Date(),
  });

  doc.markModified('accounts');
  await doc.save();

  return { isOverwrite, count: accountData.presets.size };
}

export async function saveSurvivorMapping(discordId: string, accountId: string, missionType: string, presetName: string) {
  const doc = await AutoSurvivors.findOne({ discordId });
  const accountData = doc?.accounts.get(accountId);
  if (!doc || !accountData || !accountData.presets.has(presetName)) return null;

  const isOverwrite = accountData.missionMappings.has(missionType);

  accountData.missionMappings.set(missionType, presetName);

  const wasActive = accountData.isActive;
  accountData.isActive = true;
  doc.markModified('accounts');
  await doc.save();
  if (!wasActive) await callCore('automation.autoSurvivors.activate', discordId, accountId);

  return { isOverwrite, count: accountData.missionMappings.size };
}
