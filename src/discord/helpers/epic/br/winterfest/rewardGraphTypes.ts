/**
 * Shapes of the event reward graph catalog (`/api/br/reward-graphs`, exporter `--reward-graphs`).
 * Shared by glow and the core overlay, which load the catalog differently.
 */

export interface RewardGraphItem {
  templateId: string | null;
  name: string | null;
  icon: string | null;
  quantity: number;
  chase: boolean;
  /** Name per bot language (exporter fills it from the cosmetics export and the locres dump). */
  names?: Record<string, string>;
  /** FText key of the name. */
  nameKey?: string;
}

export interface RewardGraphNode {
  nodeId: string;
  requiredKey: string | null;
  keyCount: number;
  minKeyCountToUnlock: number;
  daysFromEventStart: number;
  numNodeUnlocksRequired: number;
  parents: string[];
  children: string[];
  grantedAtGraphDestruction: boolean;
  chase: boolean;
  rewards: RewardGraphItem[];
}

export interface RewardGraphKey {
  templateId: string | null;
  nodeTag: string | null;
  maxCount: number;
  initialCount: number;
  perDay: number;
}

export interface RewardGraphDefinition {
  templateId: string;
  asset: string;
  path: string;
  keys: RewardGraphKey[];
  nodes: RewardGraphNode[];
}

export interface RewardGraphCatalog {
  schemaVersion: number;
  build: string;
  generatedAt: string;
  graphs: RewardGraphDefinition[];
}

export const REWARD_GRAPH_CACHE_TTL_MS = 10 * 60 * 1000;

export function isRewardGraphCatalog(data: unknown): data is RewardGraphCatalog {
  const catalog = data as RewardGraphCatalog | null;
  return catalog?.schemaVersion === 1 && typeof catalog.build === 'string'
    && Array.isArray(catalog.graphs) && catalog.graphs.every((graph) =>
      typeof graph?.templateId === 'string' && Array.isArray(graph.keys)
      && graph.keys.every((key) => key && (key.templateId === null || typeof key.templateId === 'string'))
      && Array.isArray(graph.nodes) && graph.nodes.every((node) =>
        typeof node?.nodeId === 'string'
        && Array.isArray(node.parents) && node.parents.every((parent: unknown) => typeof parent === 'string')
        && [node.keyCount, node.minKeyCountToUnlock, node.numNodeUnlocksRequired]
          .every((value) => Number.isInteger(value) && value >= 0)
        && Array.isArray(node.rewards) && node.rewards.every((reward) =>
          reward && (reward.templateId === null || typeof reward.templateId === 'string')
          && (reward.name === null || typeof reward.name === 'string'))));
}

/**
 * Template types of reward graph items. The athena profile uses "AthenaRewardGraph:s44_winterfest"
 * (seen 2026-12-17) while the asset class, and so the exporter catalog, is "AthenaRewardEventGraph:".
 */
export const REWARD_GRAPH_TYPES = ['AthenaRewardGraph', 'AthenaRewardEventGraph'] as const;

/** Lowercase asset name of a reward graph templateId ("s44_winterfest"), or null for other items. */
export function rewardGraphName(templateId: string): string | null {
  const sep = templateId.indexOf(':');
  if (sep < 0) return null;
  const type = templateId.slice(0, sep).toLowerCase();
  if (!REWARD_GRAPH_TYPES.some((t) => t.toLowerCase() === type)) return null;
  return templateId.slice(sep + 1).toLowerCase() || null;
}

/** Winterfest key token: "Token:athena_s44_winterfest_key" (2026) or "Token:athenawinterfest_key" (older). */
export const WINTERFEST_KEY_PATTERN = /^token:athena_?(?:s\d+_)?winterfest_key$/i;

/** Whether a graph templateId or one of its key templateIds points at Winterfest. */
export function isWinterfestGraph(templateId: string, keyTemplateIds: Array<string | null | undefined> = []): boolean {
  return /winterfest|wf\d|holiday/i.test(templateId)
    || keyTemplateIds.some((key) => typeof key === 'string' && WINTERFEST_KEY_PATTERN.test(key));
}

/** The catalog entry for a profile graph item, matched by asset name whatever its template type. */
export function findGraphDefinition(
  catalog: RewardGraphCatalog | null,
  templateId: string,
): RewardGraphDefinition | null {
  if (!catalog) return null;
  const wanted = rewardGraphName(templateId) ?? templateId.toLowerCase();
  return catalog.graphs.find((g) => (rewardGraphName(g.templateId) ?? g.templateId.toLowerCase()) === wanted) ?? null;
}
