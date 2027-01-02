import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { SupportedLanguage } from '#helpers/locales/index.ts';
import { getStwItemTranslation, hasStwItemTranslation } from '../shop/stwShopTranslations.ts';
import { loadStwAssetCatalogs } from '../shop/stwShopAssets.ts';
import { hasStwInventoryGameIcon } from './stwInventoryAssets.ts';
import {
  normalizeIngredientCatalogId,
  resolveIngredientCatalogKey,
  resolveIngredientRarityFromCatalog,
  resolveWorldItemRarity,
} from './stwInventoryIngredientRarity.ts';
import { resolveStwRarity } from '../shop/stwShopCatalog.ts';
import { getStwPowerLevel } from '../gameplay/stwPowerLevel.ts';
import { getEmoji, getEmojiByShortName, type EMOJI_IDS } from '#helpers/core/emojis.ts';

export type StwInventorySource = 'campaign' | 'venture' | 'storage';

export const STW_INVENTORY_PROFILE: Record<StwInventorySource, string> = {
  campaign: 'theater0',
  venture: 'theater2',
  storage: 'outpost0',
};

export type StwInventoryCategory =
  | 'weapons'
  | 'traps'
  | 'materials'
  | 'ingredients'
  | 'ammo';

export type StwInventoryRarityCode = 'c' | 'uc' | 'r' | 'vr' | 'sr' | 'er' | 'ur';

const RAREZA_EMOJI_KEYS = {
  weapon: {
    c: 'weapon_c',
    uc: 'weapon_uc',
    r: 'weapon_r',
    vr: 'weapon_vr',
    sr: 'weapon_sr',
    default: 'weapon_r',
  },
  trap: {
    c: 'trap_c',
    uc: 'trap_uc',
    r: 'trap_r',
    vr: 'trap_vr',
    sr: 'trap_sr',
    default: 'trap_r',
  },
} as const satisfies Record<'weapon' | 'trap', Record<string, keyof typeof EMOJI_IDS>>;

const NOMBRE_EMOJI_KEYS: Record<string, string> = {
  'Cordel firme': 'ingredients_twine_t03',
  'Cordel paliducho': 'ingredients_twine_t01',
  'Cordel esculpido': 'ingredients_twine_t05',
  'Cordel simple': 'ingredients_twine_t02',
  'Cordel fibroso': 'ingredients_twine_t04',
  'Polvo de mineral oxidado': 'ingredients_powder_t05',
  'Polvo de mineral negro carbón': 'ingredients_powder_t04',
  'Polvo de mineral fino': 'ingredients_powder_t03',
  'Polvo de mineral simple': 'ingredients_powder_t02',
  'Polvo de mineral tosco': 'ingredients_powder_t01',
  'Mena de plata': 'ingredients_ore_silver',
  'Mena de obsidiana': 'ingredients_obsidian',
  'Mena de malaquita': 'ingredients_malachite',
  'Mena de cobre': 'ingredients_ore_copper',
  'Mena de radiantita': 'ingredients_ore_brightcore',
  Carbón: 'ingredients_ore_coal',
  'Mena en bruto': 'ingredients_ore_alloy',
  Tablones: 'ingredients_planks',
  'Resina adhesiva': 'ingredients_resin',
  'Turcas y tornillos': 'ingredients_nuts_bolts',
  'Piezas mecánicas lustrosas': 'ingredients_mechanical_parts_t04',
  'Piezas mecánicas eficientes': 'ingredients_mechanical_parts_t05',
  'Piezas mecánicas firmes': 'ingredients_mechanical_parts_t03',
  'Piezas mecánicas simples': 'ingredients_mechanical_parts_t02',
  'Piezas mecánicas oxidadas': 'ingredients_mechanical_parts_t01',
  'Hierbas fibrosas': 'ingredients_herbs',
  'Pétalos de flores': 'ingredients_flowers',
  'Cristal de cuarzo': 'ingredients_crystal_quartz',
  'Cristal de rayosol': 'ingredients_crystal_sunbeam',
  'Cristal de pizcasombra': 'ingredients_crystal_shadowshard',
  'Polvo explosivo': 'ingredients_blast_powder',
  Pilas: 'ingredients_batteries',
  Beicon: 'ingredients_bacon',
  'Cinta americana': 'ingredients_duct_tape',
  Tornillos: 'ingredients_nuts_bolts',
  'Batería activa': 'ingredients_rare_powercell',
  'Chisme giratorio': 'ingredients_rare_mechanism',
  Madera: 'building_mats_wooditemdata',
  Piedra: 'building_mats_stoneitemdata',
  Metal: 'building_mats_metalitemdata',
  'Sturdy Twine': 'ingredients_twine_t03',
  'Stringy Twine': 'ingredients_twine_t01',
  'Carved Twine': 'ingredients_twine_t05',
  'Simple Twine': 'ingredients_twine_t02',
  'Peaky Twine': 'ingredients_twine_t04',
  'Oxidized Mineral Powder': 'ingredients_powder_t05',
  'Char-black Mineral Powder': 'ingredients_powder_t04',
  'Fine-grain Mineral Powder': 'ingredients_powder_t03',
  'Simple Mineral Powder': 'ingredients_powder_t02',
  'Rough Mineral Powder': 'ingredients_powder_t01',
  'Silver Ore': 'ingredients_ore_silver',
  'Obsidian Ore': 'ingredients_obsidian',
  'Malachite Ore': 'ingredients_malachite',
  'Copper Ore': 'ingredients_ore_copper',
  'Brightcore Ore': 'ingredients_ore_brightcore',
  Coal: 'ingredients_ore_coal',
  'Rough Ore': 'ingredients_ore_alloy',
  Planks: 'ingredients_planks',
  'Adhesive Resin': 'ingredients_resin',
  "Nuts 'n' Bolts": 'ingredients_nuts_bolts',
  'Sleek Mechanical Parts': 'ingredients_mechanical_parts_t04',
  'Efficient Mechanical Parts': 'ingredients_mechanical_parts_t05',
  'Sturdy Mechanical Parts': 'ingredients_mechanical_parts_t03',
  'Simple Mechanical Parts': 'ingredients_mechanical_parts_t02',
  'Rusty Mechanical Parts': 'ingredients_mechanical_parts_t01',
  'Fibrous Herbs': 'ingredients_herbs',
  'Flower Petals': 'ingredients_flowers',
  'Quartz Crystal': 'ingredients_crystal_quartz',
  'Sunbeam Crystal': 'ingredients_crystal_sunbeam',
  'Shadowshard Crystal': 'ingredients_crystal_shadowshard',
  'Blast Powder': 'ingredients_blast_powder',
  Batteries: 'ingredients_batteries',
  Bacon: 'ingredients_bacon',
  'Duct Tape': 'ingredients_duct_tape',
  Screws: 'ingredients_nuts_bolts',
  'Active Powercell': 'ingredients_rare_powercell',
  'Rotating Gizmo': 'ingredients_rare_mechanism',
  Wood: 'building_mats_wooditemdata',
  Stone: 'building_mats_stoneitemdata',
  metalitemdata: 'building_mats_metalitemdata',
};

const ORDEN_RAREZA: Record<string, number> = { ur: 0, er: 0, sr: 1, vr: 2, r: 3, uc: 4, c: 5 };

/** Internal / non-loot templateId fragments (building pieces, badges, quest junk, etc.). */
const BLOCKED_TEMPLATE_SNIPPETS = [
  'buildingitemdata',
  'edittool',
  'questitem',
  'missionitem',
  'starlightkey',
  'starlightcoin',
  'starlight_badge',
  'defaultbackpack',
  'survivorextraction',
  'campaignbadge',
  'scorebonus',
  'criticalmission',
  'hordemode',
  'hordecombat',
  'hordebuilding',
  'hordeutility',
  'endlessutility',
  'utilityscore',
  'pts_',
  'etm_',
  'eac_',
  'winterquest',
  'gathercollect',
  'secondarymission',
  'permaniteitem',
  'phoenix_',
  'healingglobe',
];

export function isBlockedStwInventoryTemplateId(templateId: string): boolean {
  const raw = templateId.split(':')[1]?.toLowerCase() ?? '';
  if (!raw) return true;
  return BLOCKED_TEMPLATE_SNIPPETS.some((snippet) => raw.includes(snippet));
}

/** Item is shown in inventory list/image only with a real translation + game icon. */
export function isDisplayableStwInventoryItem(
  templateId: string,
  lang: SupportedLanguage,
  catalogs = loadStwAssetCatalogs(),
): boolean {
  if (isBlockedStwInventoryTemplateId(templateId)) return false;
  if (!hasStwItemTranslation(templateId, lang)) return false;
  if (!hasStwInventoryGameIcon(templateId, catalogs)) return false;
  return true;
}

const RARITY_COLORS: Record<string, string> = {
  c: '#9ca3af',
  uc: '#22c55e',
  r: '#3b82f6',
  vr: '#a855f7',
  sr: '#f59e0b',
  er: '#f59e0b',
  ur: '#f97316',
};

export interface StwInventoryItem {
  templateId: string;
  nombre: string;
  emojiMarkup: string;
  iconUrl: string | null;
  cantidad: number;
  stacks: number;
  nivel: number;
  rareza: StwInventoryRarityCode | null;
  categoria: StwInventoryCategory;
  prioridad: number;
}

export function discordEmojiToCdnUrl(markup: string): string | null {
  const m = markup.match(/<?a?:\w+:(\d+)>?/);
  if (!m?.[1]) return null;
  const animated = markup.startsWith('<a:');
  return `https://cdn.discordapp.com/emojis/${m[1]}.${animated ? 'gif' : 'png'}?size=64&quality=lossless`;
}

export function rarityAccentColor(rareza: StwInventoryRarityCode | null): string {
  if (!rareza) return '#6b7280';
  return RARITY_COLORS[rareza] ?? '#6b7280';
}

function extractRarity(templateId: string): StwInventoryRarityCode | null {
  const m = templateId.match(/_(vr|sr|er|ur|r|uc|c)(?:_|$)/i);
  return m ? (m[1].toLowerCase() as StwInventoryRarityCode) : null;
}

/**
 * Rarity for inventory — schematics use starting_rarity (mythic ≠ legendary template suffix).
 */
export function resolveStwInventoryItemRarity(
  templateId: string,
  startingRarity?: string | null,
): StwInventoryRarityCode | null {
  const [typeRaw] = templateId.split(':');
  const type = typeRaw.toLowerCase();

  if (type === 'weapon' || type === 'trap') {
    return resolveStwRarity(templateId, startingRarity);
  }

  const rawId = templateId.split(':')[1] ?? '';

  if (type === 'ingredient') {
    const fromCatalog = resolveIngredientRarityFromCatalog(normalizeIngredientCatalogId(rawId));
    return fromCatalog ?? 'c';
  }

  const fromPattern = extractRarity(templateId);
  if (fromPattern) return fromPattern;

  if (type === 'worlditem') {
    return resolveWorldItemRarity(rawId);
  }

  if (type === 'ammo') return 'c';

  return null;
}

function esTrampa(templateId: string, nombre: string): boolean {
  if (templateId.startsWith('Trap:')) return true;
  const n = nombre.toLowerCase();
  const hints = ['trampa', 'trap', 'ceiling', 'floor', 'wall', 'launcher', 'campfire', 'dynamo'];
  return hints.some((h) => n.includes(h));
}

function resolveInventoryPowerLevel(
  categoria: StwInventoryCategory,
  levelJuego: number,
  rareza: StwInventoryRarityCode | null,
): number {
  if (!(levelJuego > 0)) return 0;
  if (categoria === 'weapons' || categoria === 'traps') {
    return getStwPowerLevel(rareza ?? 'c', levelJuego);
  }
  return 0;
}

function emojiForItem(templateId: string, nombre: string): string {
  const namedKey = NOMBRE_EMOJI_KEYS[nombre];
  if (namedKey) {
    const hit = getEmojiByShortName(namedKey, '');
    if (hit) return hit;
  }
  const rareza = resolveStwInventoryItemRarity(templateId);
  const trap = esTrampa(templateId, nombre);
  if (trap) {
    const key = rareza && rareza in RAREZA_EMOJI_KEYS.trap
      ? RAREZA_EMOJI_KEYS.trap[rareza as keyof typeof RAREZA_EMOJI_KEYS.trap]
      : RAREZA_EMOJI_KEYS.trap.default;
    return getEmoji(null, key);
  }
  const key = rareza && rareza in RAREZA_EMOJI_KEYS.weapon
    ? RAREZA_EMOJI_KEYS.weapon[rareza as keyof typeof RAREZA_EMOJI_KEYS.weapon]
    : RAREZA_EMOJI_KEYS.weapon.default;
  return getEmoji(null, key);
}

function parseCategory(templateId: string): StwInventoryCategory | null {
  if (templateId.startsWith('Ammo:')) return 'ammo';
  if (templateId.startsWith('Weapon:')) return 'weapons';
  if (templateId.startsWith('Trap:')) return 'traps';
  if (templateId.startsWith('WorldItem:')) return 'materials';
  if (templateId.startsWith('Ingredient:')) return 'ingredients';
  return null;
}

/** Orden por defecto en imagen/lista: armas → trampas → ingredientes → resto. */
const CATEGORY_SORT_ORDER: Record<StwInventoryCategory, number> = {
  weapons: 1,
  traps: 2,
  ammo: 3,
  ingredients: 4,
  materials: 5,
};

export function inventoryMergeKey(
  templateId: string,
  categoria: StwInventoryCategory,
  nombre: string,
  rareza: StwInventoryRarityCode | null,
  nivel: number,
): string {
  if (categoria === 'weapons' || categoria === 'traps') {
    return `${nombre}::${rareza ?? 'x'}::${nivel}`;
  }
  if (categoria === 'ingredients') {
    const rawId = templateId.split(':')[1] ?? '';
    const catalogKey = resolveIngredientCatalogKey(normalizeIngredientCatalogId(rawId));
    return `${catalogKey}::${nivel}`;
  }
  return `${nombre}::${nivel}`;
}

function prioridadCategoria(cat: StwInventoryCategory): number {
  return CATEGORY_SORT_ORDER[cat] ?? 99;
}

export function sortInventoryItems(items: StwInventoryItem[]): StwInventoryItem[] {
  return [...items].sort((a, b) => {
    const catA = CATEGORY_SORT_ORDER[a.categoria] ?? 99;
    const catB = CATEGORY_SORT_ORDER[b.categoria] ?? 99;
    if (catA !== catB) return catA - catB;

    const ra = a.rareza ?? 'z';
    const rb = b.rareza ?? 'z';
    if (ORDEN_RAREZA[ra] !== ORDEN_RAREZA[rb]) {
      return (ORDEN_RAREZA[ra] ?? 99) - (ORDEN_RAREZA[rb] ?? 99);
    }
    if (a.nivel !== b.nivel) return b.nivel - a.nivel;
    return a.nombre.localeCompare(b.nombre);
  });
}

function extractProfileItems(profileBody: unknown): Record<string, any> {
  const body = profileBody as {
    profileChanges?: Array<{ profile?: { items?: Record<string, unknown> } }>;
    data?: { profileChanges?: Array<{ profile?: { items?: Record<string, unknown> } }> };
  };
  return (body?.profileChanges?.[0]?.profile?.items
    ?? body?.data?.profileChanges?.[0]?.profile?.items
    ?? {}) as Record<string, any>;
}

export async function fetchStwInventoryItems(
  accountId: string,
  accessToken: string,
  source: StwInventorySource,
  lang: SupportedLanguage,
  profileBody?: unknown,
): Promise<StwInventoryItem[]> {
  const catalogs = loadStwAssetCatalogs();
  const items: Record<string, any> = profileBody
    ? extractProfileItems(profileBody)
    : extractProfileItems(await composeMCP({
      profile: STW_INVENTORY_PROFILE[source],
      operation: 'QueryProfile',
      accountId,
      accessToken,
      body: {},
    }));
  const merged = new Map<string, StwInventoryItem>();

  for (const itemData of Object.values(items)) {
    const templateId = String(itemData?.templateId ?? '');
    const categoria = parseCategory(templateId);
    if (!categoria) continue;

    if (!isDisplayableStwInventoryItem(templateId, lang, catalogs)) continue;

    const nombre = getStwItemTranslation(templateId, lang);
    if (!nombre) continue;

    const startingRarity = itemData?.attributes?.starting_rarity as string | undefined;
    const rareza = resolveStwInventoryItemRarity(templateId, startingRarity);
    const emojiMarkup = emojiForItem(templateId, nombre);
    const cantidad = Number(itemData?.quantity ?? 1);
    const levelJuego = Number(itemData?.attributes?.level ?? 0);
    const nivel = resolveInventoryPowerLevel(categoria, levelJuego, rareza);
    const key = inventoryMergeKey(templateId, categoria, nombre, rareza, nivel);

    const existing = merged.get(key);
    if (existing) {
      existing.cantidad += cantidad;
      existing.stacks += 1;
    } else {
      merged.set(key, {
        templateId,
        nombre,
        emojiMarkup,
        iconUrl: discordEmojiToCdnUrl(emojiMarkup),
        cantidad,
        stacks: 1,
        nivel,
        rareza,
        categoria,
        prioridad: prioridadCategoria(categoria),
      });
    }
  }

  return sortInventoryItems(Array.from(merged.values()));
}
