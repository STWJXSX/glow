import { isLockerPerfEnabled, LockerPerf } from './locker/lockerPerf.ts';
import type { LockerFormat } from './locker/lockerFormat.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import {
  filterCosmeticIds,
  type LockerFilters,
} from './locker/cosmeticFilters.ts';
import {
  generateLockerImage,
  isLockerExclusiveCosmetic,
  LOCKER_IMAGE_FILE_NAME,
  loadFortniteCosmeticCatalog,
  parseLockerCosmeticsFromProfile,
} from './locker/index.ts';
import { enrichRawLockerCosmetics, filterRawLockerByTypes } from './locker/lockerCosmeticResolve.ts';
import { renderMostUsedImage, summarizeMostUsed, type CosmeticUsage, type MostUsedItem, type MostUsedTexts } from './locker/lockerMostUsed.ts';
import { ensureSlurpCatalog, getSlurpCosmeticByIdSync } from '#helpers/core/slurpdbApi.ts';
import { estimateShopPrice } from './locker/lockerValue.ts';
import { mapRawToDisplay } from './locker/lockerCosmeticApi.ts';
import type { LockerOverview } from '#helpers/commands/br/lockerPanel.ts';
import { callCore } from '../../../api/glowCore.ts';
import type { LockerCosmeticTypeFilter, RawLockerCosmetic } from './locker/types.ts';
import { log } from '#helpers/core/logger.ts';
export { LOCKER_IMAGE_FILE_NAME };

export interface LockerBotGenerateResult {
  success: boolean;
  buffer?: Buffer;
  buffers?: Buffer[];
  fileName?: string;
  count?: number;
  exclusiveCount?: number;
  pageCount?: number;
  timeSec?: string;
  error?: string;
}

export async function fetchAthenaProfile(
  accountId: string,
  accessToken: string,
): Promise<unknown> {
  const profileData = await composeMCP({
    profile: 'athena',
    operation: 'QueryProfile',
    body: {},
    accountId,
    accessToken,
  });
  return profileData;
}

export async function countLockerCosmetics(
  accountId: string,
  accessToken: string,
  cosmeticTypes: string | string[],
): Promise<number> {
  try {
    const types = (Array.isArray(cosmeticTypes) ? cosmeticTypes : [cosmeticTypes]) as LockerCosmeticTypeFilter[];
    const profile = await fetchAthenaProfile(accountId, accessToken);
    const catalog = await loadFortniteCosmeticCatalog('en');
    const raw = filterRawLockerByTypes(
      enrichRawLockerCosmetics(parseLockerCosmeticsFromProfile(profile, types), catalog),
      types,
    );
    return raw.length;
  } catch {
    return 0;
  }
}

async function resolveAllowedIds(
  raw: RawLockerCosmetic[],
  filters: LockerFilters,
): Promise<ReadonlySet<string> | undefined> {
  const hasRarityFilter = !filters.rarities.includes('all');
  const hasChapterFilter = !filters.chapters.includes('all');
  const hasExclusiveFilter = filters.exclusive;

  if (!hasRarityFilter && !hasChapterFilter && !hasExclusiveFilter) {
    return undefined;
  }

  let filtered = raw;

  if (hasExclusiveFilter) {
    filtered = filtered.filter((item) => isLockerExclusiveCosmetic(item.id, item.unlockedVariants));
  }

  let ids = filtered.map((item) => item.id);

  if (hasRarityFilter || hasChapterFilter) {
    ids = await filterCosmeticIds(ids, { ...filters, exclusive: false });
  }

  return new Set(ids.map((id) => id.toLowerCase()));
}

/** How many cosmetics of each type the locker image would show, and what they are worth. */
export async function summarizeLocker(profileBody: unknown, lang: SupportedLanguage): Promise<LockerOverview> {
  const [catalog, slurp] = await Promise.all([
    loadFortniteCosmeticCatalog(lang), ensureSlurpCatalog().catch(() => null),
  ]);
  const overview: LockerOverview = { counts: {}, total: 0, exclusive: 0, value: slurp && 0 };
  for (const item of enrichRawLockerCosmetics(parseLockerCosmeticsFromProfile(profileBody, ['all']), catalog)) {
    const isExclusive = isLockerExclusiveCosmetic(item.id, item.unlockedVariants);
    if (!mapRawToDisplay(item, catalog, isExclusive)) continue;
    overview.counts[item.type] = (overview.counts[item.type] ?? 0) + 1;
    overview.total++;
    if (isExclusive) overview.exclusive++;
    if (overview.value !== null) overview.value += estimateShopPrice(getSlurpCosmeticByIdSync(item.id));
  }
  return overview;
}

/** Null when Epic has no usage to show for this account. */
export async function generateMostUsedForAccount(params: {
  accountId: string;
  accessToken: string;
  displayName: string;
  lang: SupportedLanguage;
  texts: (favourite: MostUsedItem) => MostUsedTexts;
}): Promise<Buffer | null> {
  const [profileBody, usage] = await Promise.all([
    fetchAthenaProfile(params.accountId, params.accessToken),
    callCore<CosmeticUsage>('locker.cosmeticUsage', params.accountId, params.accessToken),
  ]);
  const summary = await summarizeMostUsed(profileBody, usage, params.lang);
  return renderMostUsedImage(summary, params.texts, params.displayName, params.lang);
}

export async function generateLockerForAccount(params: {
  accountId: string;
  accessToken: string;
  displayName: string;
  lang: SupportedLanguage;
  filters: LockerFilters;
  discordUserId?: string;
  format?: LockerFormat;
  onPrepared?: (count: number) => Promise<void>;
}): Promise<LockerBotGenerateResult> {
  const start = performance.now();
  const perf = isLockerPerfEnabled() ? new LockerPerf('locker') : null;
  const types = params.filters.types as LockerCosmeticTypeFilter[];

  try {
    const profileBody = await fetchAthenaProfile(params.accountId, params.accessToken);
    perf?.lap('Epic profile');
    const raw = parseLockerCosmeticsFromProfile(profileBody, types);
    if (!raw.length) {
      return { success: false, error: 'No se encontraron cosméticos' };
    }

    const allowedIds = await resolveAllowedIds(raw, params.filters);

    if (allowedIds && allowedIds.size === 0) {
      return { success: false, error: 'No cosmetics match the filters' };
    }

    perf?.lap('filters');
    const result = await generateLockerImage({
      profileBody,
      format: params.format,
      onPrepared: params.onPrepared,
      lang: params.lang,
      types,
      displayName: params.displayName,
      accountId: params.accountId,
      accessToken: params.accessToken,
      discordUserId: params.discordUserId,
      allowedIds,
      exclusiveOnly: params.filters.exclusive,
    });

    const timeSec = ((performance.now() - start) / 1000).toFixed(2);
    perf?.lap('image');
    perf?.flush();
    return {
      success: true,
      buffer: result.buffer,
      buffers: result.pages.map((page) => page.buffer),
      fileName: result.fileName || LOCKER_IMAGE_FILE_NAME,
      count: result.itemCount,
      exclusiveCount: result.exclusiveCount,
      pageCount: result.pages.length,
      timeSec,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    log.commands.error(
      { error: message, stack, accountId: params.accountId, types },
      'Locker image generation failed',
    );
    if (message.includes('No displayable') || message.includes('No locker')) {
      return { success: false, error: 'No cosmetics match the filters' };
    }
    return { success: false, error: message };
  }
}
