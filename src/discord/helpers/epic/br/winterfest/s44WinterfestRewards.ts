/**
 * Winterfest 2026 (S44) presents, known before the 44.10 mappings are public.
 *
 * Read on 2026-12-17 from the raw bytes of `Winterfest/Items/RewardGraph/S44/S44_Winterfest`
 * (`MapProbe --vfs-dump` writes `<asset>.bin`): unversioned properties still serialize FNames as
 * (name index, number), so each node block shows its key, the node tags it lists (own tag last) and its
 * reward soft paths in order, plus `NumNodeUnlocksRequired` (4 on A.1, 8 on A.2).
 * Confirmed on real accounts: A.3 gave Snowbud, A.5 gave Snow Scanner, A.1 and A.2 locked on fresh accounts.
 *
 * Confirmed with the 44.10 mappings on 2026-12-17: the exporter read the same 14 nodes, rewards and
 * NumNodeUnlocksRequired. Names in 18 languages are in s44WinterfestNames.ts. The exported reward graph
 * catalog (`/api/br/reward-graphs`) is preferred when it lists S44_Winterfest with nodes.
 */

import { S44_WINTERFEST_NAMES } from '#helpers/epic/br/winterfest/s44WinterfestNames.ts';

export type StaticRewardKind =
  | 'outfit' | 'backBling' | 'pickaxe' | 'glider' | 'contrail' | 'wrap' | 'emoticon' | 'spray'
  | 'jamTrack' | 'sprite' | 'gizmo';

export interface StaticReward {
  /** Profile templateId, or a prefix for rewards drawn at random (jam track). */
  templateId: string;
  kind: StaticRewardKind;
  /** English display name. */
  name: string;
  /** Short name of the app emoji with the reward icon (assets/emojis/core/<emoji>.webp). */
  emoji?: string;
}

export interface StaticNode {
  nodeId: string;
  /** Presents that must be opened before this one can be. */
  unlocksRequired: number;
  /** Main reward first; the rest are bonus rewards of the same present. */
  rewards: StaticReward[];
}

export interface StaticEventGraph {
  /** Reward graph asset name, as in "AthenaRewardGraph:s44_winterfest". */
  graph: string;
  nodes: StaticNode[];
}

const R = {
  snaffle: { templateId: 'AthenaCharacter:character_patientbengal', kind: 'outfit', name: 'Snaffle', emoji: 'wf44_snaffle' },
  tanker: { templateId: 'AthenaCharacter:character_foggysnug', kind: 'outfit', name: 'Tanker', emoji: 'wf44_tanker' },
  snowbud: { templateId: 'MagpieEntitlementReward:magpiereward_snowman_sprite', kind: 'sprite', name: 'Snowbud', emoji: 'wf44_snowbud' },
  winterKitBag: { templateId: 'AthenaBackpack:backpack_garlandbouquet', kind: 'backBling', name: 'Winter Kit Bag', emoji: 'wf44_winterkitbag' },
  snowScanner: { templateId: 'AthenaBackpack:backpack_garlandleaves', kind: 'backBling', name: 'Snow Scanner', emoji: 'wf44_snowscanner' },
  snowyRavers: { templateId: 'AthenaPickaxe:pickaxe_garlandbouquet', kind: 'pickaxe', name: 'Snowy Ravers', emoji: 'wf44_snowyravers' },
  peppermintThumper: { templateId: 'AthenaPickaxe:pickaxe_garlandleaves', kind: 'pickaxe', name: 'Peppermint Thumper', emoji: 'wf44_peppermint' },
  holidayHerald: { templateId: 'AthenaGlider:glider_holidayllama', kind: 'glider', name: 'Holiday Herald', emoji: 'wf44_herald' },
  wintryRoadfaller: { templateId: 'AthenaSkyDiveContrail:contrail_squalltunnel', kind: 'contrail', name: 'Wintry Roadfaller', emoji: 'wf44_roadfaller' },
  winterWrappings: { templateId: 'AthenaItemWrap:wrap_greenlobster', kind: 'wrap', name: 'Winter Wrappings', emoji: 'wf44_wrappings' },
  walkabout: { templateId: 'AthenaDance:spray_s44winterfest', kind: 'spray', name: "Snaffle's Walkabout", emoji: 'wf44_walkabout' },
  winterFlex: { templateId: 'AthenaDance:spray_s44winterfest2', kind: 'spray', name: 'Winter Flex', emoji: 'wf44_winterflex' },
  dynamite: { templateId: 'AthenaDance:spray_s44winterfest3', kind: 'spray', name: 'Dynamite Ho Ho Ho', emoji: 'wf44_dynamite' },
  deerest: { templateId: 'AthenaDance:emoticon_s44winterfest', kind: 'emoticon', name: 'Deerest Holidays', emoji: 'wf44_deerest' },
  jamTrack: { templateId: 'SparksSong:sid_placeholder_1025', kind: 'jamTrack', name: 'Deck The Wall', emoji: 'wf44_jamtrack' },
  portACrate: { templateId: 'MagpieEntitlementReward:magpiereward_morningbell_portablecrategizmo_s44', kind: 'gizmo', name: 'Port-A-Crate', emoji: 'wf44_portacrate' },
  infiniteAnchor: { templateId: 'MagpieEntitlementReward:magpiereward_morningbell_runsavergizmo_s44', kind: 'gizmo', name: 'Infinite Anchor', emoji: 'wf44_anchor' },
} satisfies Record<string, StaticReward>;

const node = (id: string, rewards: StaticReward[], unlocksRequired = 0): StaticNode =>
  ({ nodeId: `ERG.Node.${id}`, unlocksRequired, rewards });

export const S44_WINTERFEST: StaticEventGraph = {
  graph: 's44_winterfest',
  nodes: [
    node('A.1', [R.snaffle], 4),
    node('A.2', [R.tanker], 8),
    node('A.3', [R.snowbud]),
    node('A.4', [R.winterKitBag]),
    node('A.5', [R.snowScanner]),
    node('A.6', [R.snowyRavers]),
    node('A.7', [R.peppermintThumper]),
    node('A.8', [R.holidayHerald, R.infiniteAnchor]),
    node('A.9', [R.wintryRoadfaller, R.infiniteAnchor]),
    node('A.10', [R.winterWrappings, R.infiniteAnchor]),
    node('A.11', [R.walkabout, R.portACrate]),
    node('A.12', [R.winterFlex, R.portACrate]),
    node('B.1', [R.deerest, R.portACrate]),
    node('A.13', [R.jamTrack, R.dynamite]),
  ],
};

const STATIC_GRAPHS: StaticEventGraph[] = [S44_WINTERFEST];

/** Static data for a reward graph templateId ("AthenaRewardGraph:s44_winterfest"), if any. */
export function staticEventGraph(templateId: string): StaticEventGraph | null {
  const name = templateId.slice(templateId.indexOf(':') + 1).toLowerCase();
  return STATIC_GRAPHS.find((g) => g.graph === name) ?? null;
}

/** The static reward matching a granted templateId (exact, or by prefix for random rewards). */
export function staticReward(graph: StaticEventGraph | null, templateId: string): StaticReward | null {
  if (!graph) return null;
  const wanted = templateId.toLowerCase();
  const rewards = graph.nodes.flatMap((n) => n.rewards);
  return rewards.find((r) => r.templateId.toLowerCase() === wanted)
    ?? rewards.find((r) => r.templateId.endsWith('_') && wanted.startsWith(r.templateId.toLowerCase()))
    ?? null;
}

/** "AthenaDance:spray_x" → "spray_x": graph, profile and cosmetics export disagree on some types. */
export function rewardItemId(templateId: string): string {
  return templateId.slice(templateId.indexOf(':') + 1).toLowerCase();
}

const STATIC_BY_ITEM = new Map<string, StaticReward>(
  STATIC_GRAPHS.flatMap((g) => g.nodes.flatMap((n) => n.rewards)).map((r) => [rewardItemId(r.templateId), r]),
);

/** Static reward of any known graph, by item id whatever its template type. */
export function staticRewardByItem(templateId: string): StaticReward | null {
  return STATIC_BY_ITEM.get(rewardItemId(templateId)) ?? null;
}

/**
 * Reward name in a bot language: the catalog's own translations first, then the static table,
 * then the English name.
 */
export function localizedRewardName(
  templateId: string | null | undefined,
  english: string,
  lang: string,
  catalogNames?: Record<string, string> | null,
): string {
  const fromCatalog = catalogNames?.[lang];
  if (fromCatalog) return fromCatalog;
  if (!templateId) return english;
  return S44_WINTERFEST_NAMES[rewardItemId(templateId)]?.[lang] || english;
}
