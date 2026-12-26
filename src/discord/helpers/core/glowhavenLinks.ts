import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageCreateOptions,
} from 'discord.js';
import { resolveLanguage } from '#helpers/locales/index.ts';

export const GLOWHAVEN_BASE_URL = 'https://glowhaven.site';

const WEB_LOCALE_PREFIXES = new Set([
  'ar',
  'de',
  'es',
  'es-419',
  'fr',
  'id',
  'it',
  'ja',
  'ko',
  'pl',
  'pt-br',
  'ru',
  'th',
  'tr',
  'vi',
  'zh-hans',
  'zh-hant',
]);

export type GlowhavenSection =
  | 'shop'
  | 'shopHistory'
  | 'cosmetics'
  | 'sprites'
  | 'map'
  | 'competitive'
  | 'battlePass'
  | 'sac'
  | 'status'
  | 'worldInfo'
  | 'stw'
  | 'stwCollectionBook'
  | 'stwHeroes'
  | 'stwWeapons'
  | 'stwSurvivors'
  | 'stwDefenders'
  | 'stwMaterials'
  | 'stwCardpacks';

interface SectionConfig {
  path: string;
  en: string;
  es: string;
}

const SECTIONS: Record<GlowhavenSection, SectionConfig> = {
  shop: {
    path: '/fortnite/shop',
    en: 'Glowhaven Shop',
    es: 'Tienda en Glowhaven',
  },
  shopHistory: {
    path: '/fortnite/shop/history',
    en: 'Shop History',
    es: 'Historial de Tienda',
  },
  cosmetics: {
    path: '/fortnite/cosmetics',
    en: 'Glowhaven Cosmetics',
    es: 'Cosméticos en Glowhaven',
  },
  sprites: {
    path: '/fortnite/sprites',
    en: 'Glowhaven Sprites',
    es: 'Sprites en Glowhaven',
  },
  map: {
    path: '/fortnite/map',
    en: 'Glowhaven Map',
    es: 'Mapa en Glowhaven',
  },
  competitive: {
    path: '/fortnite/competitive',
    en: 'Glowhaven Competitive',
    es: 'Competitivo en Glowhaven',
  },
  battlePass: {
    path: '/fortnite/battle-pass',
    en: 'Glowhaven Battle Pass',
    es: 'Pase de Batalla en Glowhaven',
  },
  sac: {
    path: '/fortnite/sac',
    en: 'Glowhaven Creator Codes',
    es: 'Códigos en Glowhaven',
  },
  status: {
    path: '/fortnite/status',
    en: 'Glowhaven Status',
    es: 'Estado en Glowhaven',
  },
  worldInfo: {
    path: '/fortnite/stw/world-info',
    en: 'Glowhaven World Info',
    es: 'World Info en Glowhaven',
  },
  stw: {
    path: '/fortnite/stw',
    en: 'Glowhaven STW',
    es: 'STW en Glowhaven',
  },
  stwCollectionBook: {
    path: '/fortnite/stw/collection-book',
    en: 'Glowhaven Collection Book',
    es: 'Libro en Glowhaven',
  },
  stwHeroes: {
    path: '/fortnite/stw/heroes',
    en: 'Glowhaven Heroes',
    es: 'Héroes en Glowhaven',
  },
  stwWeapons: {
    path: '/fortnite/stw/weapons',
    en: 'Glowhaven Schematics',
    es: 'Esquemas en Glowhaven',
  },
  stwSurvivors: {
    path: '/fortnite/stw/survivors',
    en: 'Glowhaven Survivors',
    es: 'Supervivientes en Glowhaven',
  },
  stwDefenders: {
    path: '/fortnite/stw/defenders',
    en: 'Glowhaven Defenders',
    es: 'Defensores en Glowhaven',
  },
  stwMaterials: {
    path: '/fortnite/stw/materials',
    en: 'Glowhaven Materials',
    es: 'Materiales en Glowhaven',
  },
  stwCardpacks: {
    path: '/fortnite/stw/cardpacks',
    en: 'Glowhaven Llamas',
    es: 'Llamas en Glowhaven',
  },
};

export type GlowhavenQuery = Record<string, string | number | boolean | null | undefined>;

/** Maps a bot/Discord locale to the public Glowhaven URL prefix (English has no prefix). */
export function resolveGlowhavenWebLocale(lang?: string | null): string {
  if (!lang) return '';
  const resolved = resolveLanguage(lang).toLowerCase();
  if (resolved === 'en') return '';
  return WEB_LOCALE_PREFIXES.has(resolved) ? resolved : '';
}

function isSpanishLocale(lang?: string | null): boolean {
  if (!lang) return false;
  const resolved = resolveLanguage(lang);
  return resolved === 'es' || resolved === 'es-419';
}

/** Builds a localized Glowhaven URL with optional query parameters. */
export function buildGlowhavenUrl(
  path: string,
  lang?: string | null,
  query?: GlowhavenQuery,
): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const prefix = resolveGlowhavenWebLocale(lang);
  const localized = prefix ? `/${prefix}${cleanPath === '/' ? '/' : cleanPath}` : cleanPath;

  if (!query) return `${GLOWHAVEN_BASE_URL}${localized}`;

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${GLOWHAVEN_BASE_URL}${localized}?${qs}` : `${GLOWHAVEN_BASE_URL}${localized}`;
}

export interface GlowhavenButtonOptions {
  query?: GlowhavenQuery;
  label?: string;
  path?: string;
}

/** Builds a Discord link button pointing to a Glowhaven web section. */
export function buildGlowhavenButton(
  section: GlowhavenSection,
  lang?: string | null,
  options?: GlowhavenButtonOptions,
): ButtonBuilder {
  const cfg = SECTIONS[section];
  const label = options?.label ?? (isSpanishLocale(lang) ? cfg.es : cfg.en);
  const url = buildGlowhavenUrl(options?.path ?? cfg.path, lang, options?.query);
  return new ButtonBuilder()
    .setLabel(label)
    .setStyle(ButtonStyle.Link)
    .setURL(url);
}

/** Builds a single-button ActionRow pointing to a Glowhaven web section. */
export function buildGlowhavenLinkRow(
  section: GlowhavenSection,
  lang?: string | null,
  options?: GlowhavenButtonOptions,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    buildGlowhavenButton(section, lang, options),
  );
}

/**
 * Appends a Glowhaven link button to a message payload without removing existing components.
 * If the last component row is a button ActionRow with fewer than 5 buttons, adds it there;
 * otherwise appends a new ActionRow.
 */
export function withGlowhavenLinkComponent<T extends MessageCreateOptions>(
  payload: T,
  section: GlowhavenSection,
  lang?: string | null,
  options?: GlowhavenButtonOptions,
): T {
  const button = buildGlowhavenButton(section, lang, options);
  const existing = [...(payload.components ?? [])];
  const last = existing[existing.length - 1];

  if (
    last instanceof ActionRowBuilder &&
    Array.isArray(last.components) &&
    last.components.length > 0 &&
    last.components.length < 5 &&
    last.components.every((c) => c instanceof ButtonBuilder)
  ) {
    (last as ActionRowBuilder<ButtonBuilder>).addComponents(button);
    return { ...payload, components: existing };
  }

  existing.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button));
  return { ...payload, components: existing };
}
