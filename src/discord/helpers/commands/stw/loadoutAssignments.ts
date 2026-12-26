import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { translateHeroName } from '#helpers/locales/gameTranslations.ts';
import type { SupportedLanguage } from '#helpers/locales/index.ts';
import AutoLoadout from '#models/AutoLoadout.ts';

export const MISSION_TYPES = [
  'Ride the Lightning',
  'Retrieve the Data',
  'Deliver the Bomb',
  'Fight the Storm',
  'Fight Category 2 Storm',
  'Fight Category 3 Storm',
  'Fight Category 4 Storm',
  'Destroy the Encampments',
  'Build the Radar Grid',
  'Resupply',
  'Eliminate and Collect',
  'Repair the Shelter',
  'Evacuate the Shelter',
  'Rescue the Survivors',
  'Refuel the Homebase',
  'Launch the Rocket',
  'Hunt the Titan',
  'Storm Shield Defense',
  'Stabilize the Rift',
  'Hit the Road',
  'Fight the Gunslinger',
];

export interface LoadoutInfo {
  guid: string;
  index: number;
  commanderTemplateId: string;
  commanderDisplayName: string;
}

export async function fetchLoadouts(accountId: string, accessToken: string, lang: SupportedLanguage = 'en'): Promise<LoadoutInfo[]> {
  const result = await composeMCP({
    profile: 'campaign',
    operation: 'QueryProfile',
    accountId,
    accessToken,
    body: {},
  });

  const items = result.data?.profileChanges?.[0]?.profile?.items;
  if (!items) return [];

  const loadouts: LoadoutInfo[] = [];
  let index = 1;

  for (const [guid, item] of Object.entries<any>(items)) {
    if (!item.templateId?.startsWith('CampaignHeroLoadout:')) continue;

    const commanderSlot = item.attributes?.crew_members?.commanderslot;
    let commanderTemplateId = '';
    let commanderDisplayName = '';

    if (commanderSlot && items[commanderSlot]) {
      commanderTemplateId = items[commanderSlot].templateId || '';
      const translated = translateHeroName(commanderTemplateId, lang);
      if (translated !== commanderTemplateId) {
        commanderDisplayName = translated;
      } else {
        const parts = commanderTemplateId.replace('Hero:', '').split('_');
        commanderDisplayName = parts.join(' ');
      }
    }

    loadouts.push({
      guid,
      index,
      commanderTemplateId,
      commanderDisplayName: commanderDisplayName || `Loadout ${index}`,
    });
    index++;
  }

  return loadouts;
}

export async function saveLoadoutAssignment(discordId: string, accountId: string, missionType: string, loadout: LoadoutInfo) {
  const { guid: loadoutGUID, index: loadoutIndex, commanderTemplateId, commanderDisplayName } = loadout;
  let doc = await AutoLoadout.findOne({ discordId });
  if (!doc) {
    doc = new AutoLoadout({ discordId, accounts: new Map() });
  }

  let accountData = doc.accounts.get(accountId);
  if (!accountData) {
    accountData = {
      isActive: true,
      accountId,
      loadouts: new Map(),
      createdAt: new Date(),
      lastActivity: new Date(),
    };
    doc.accounts.set(accountId, accountData);
    accountData = doc.accounts.get(accountId)!;
  }

  const existing = accountData!.loadouts.get(missionType);
  const isOverwrite = Boolean(existing);

  accountData!.loadouts.set(missionType, {
    loadoutGUID,
    loadoutIndex,
    commanderTemplateId,
    commanderDisplayName,
    missionType,
  });

  doc.markModified('accounts');
  await doc.save();

  return { isOverwrite, count: accountData.loadouts.size };
}
