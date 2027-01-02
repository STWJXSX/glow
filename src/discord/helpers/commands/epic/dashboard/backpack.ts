import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, LabelBuilder, ModalBuilder,
  StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
  type MessageComponentInteraction,
} from 'discord.js';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import RecycleBackpack, {
  BACKPACK_CATEGORIES, BACKPACK_RARITIES,
  type BackpackCategory, type BackpackRarity, type BackpackSettings,
} from '#models/RecycleBackpack.ts';
import type { ConfigDeps } from './configActions.ts';
import type { DashSession } from './pages.ts';

const prefix = 'dash:backpack:';
const presets = {
  all: { weapons: BACKPACK_RARITIES, traps: BACKPACK_RARITIES },
  trapsOnly: { weapons: [], traps: BACKPACK_RARITIES },
  legendary: { weapons: ['sr'], traps: ['sr'] },
  legendaryTraps: { weapons: [], traps: ['sr'] },
} satisfies Record<string, { weapons: readonly BackpackRarity[]; traps: readonly BackpackRarity[] }>;

type SettingsPatch = Partial<Pick<BackpackSettings,
  'isActive' | 'weapons' | 'traps' | 'onlyNewTemplates' | 'protectedTemplates' | 'maxUnits' | 'reserveUnits'
>>;

export async function updateBackpackSettings(discordId: string, accountId: string, changes: SettingsPatch) {
  const patch = changes.isActive ? { ...changes, live: true } : changes;
  const path = `accounts.${accountId}`;
  const version = randomUUID();
  await RecycleBackpack.updateOne({ discordId }, { $setOnInsert: { discordId } }, { upsert: true });
  const result = await RecycleBackpack.updateOne(
    { discordId, [path]: { $exists: false } },
    { $set: { [path]: { accountId, ...patch, version } } },
  );
  if (result.matchedCount) return;

  const fields = Object.fromEntries(Object.entries({ ...patch, version }).map(([key, value]) => [`${path}.${key}`, value]));
  await RecycleBackpack.updateOne({ discordId, [path]: { $exists: true } }, { $set: fields });
}

export function renderBackpackConfig(lang: SupportedLanguage, settings: BackpackSettings | null, container: ContainerBuilder, busy: boolean) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(`recycleBackpack.${key}`, lang, vars);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(t(settings?.isActive && !settings.live ? 'simulation' : 'live')));
  container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...Object.keys(presets).map(preset => new ButtonBuilder()
      .setCustomId(prefix + preset).setLabel(t(preset)).setStyle(ButtonStyle.Secondary).setDisabled(busy)),
  ));
  for (const category of BACKPACK_CATEGORIES) {
    container.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(prefix + category).setPlaceholder(t(category))
        .setMinValues(0).setMaxValues(BACKPACK_RARITIES.length).setDisabled(busy)
        .addOptions(BACKPACK_RARITIES.map(rarity => ({
          label: `${t(category)} · ${translate(`autoconfig.recycleWizard.${rarity}`, lang)}`.slice(0, 100),
          value: rarity, default: settings?.[category].includes(rarity) ?? false,
        }))),
    ));
  }
  container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(prefix + 'onlyNew').setLabel(t('onlyNew'))
      .setStyle(settings?.onlyNewTemplates !== false ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(busy),
    new ButtonBuilder().setCustomId(prefix + 'limits').setLabel(t('limits')).setStyle(ButtonStyle.Secondary).setDisabled(busy),
  ));
  const last = settings?.live ? settings.lastRun : settings?.lastPreview;
  if (last?.at) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      t(settings?.live ? 'lastRun' : 'lastPreview', { count: last.units, time: `<t:${Math.floor(new Date(last.at).getTime() / 1000)}:R>` }),
    ));
  }
}

export async function handleBackpackConfig(i: MessageComponentInteraction, deps: ConfigDeps, session: DashSession): Promise<boolean> {
  const action = i.customId.slice(prefix.length);
  const t = (key: string) => translate(`recycleBackpack.${key}`, deps.lang);
  let patch: SettingsPatch;
  if (action === 'limits' && i.isButton()) {
    const modalId = prefix + randomUUID();
    const modal = new ModalBuilder().setTitle(t('limits')).setCustomId(modalId);
    for (const [key, value, maxLength, style] of [
      ['maxUnits', String(deps.state.backpack?.maxUnits ?? 100), 4, TextInputStyle.Short],
      ['reserveUnits', String(deps.state.backpack?.reserveUnits ?? 0), 4, TextInputStyle.Short],
      ['protectedTemplates', (deps.state.backpack?.protectedTemplates ?? []).join('\n'), 2000, TextInputStyle.Paragraph],
    ] as const) {
      const field = new TextInputBuilder().setCustomId(key).setStyle(style).setMaxLength(maxLength)
        .setRequired(key !== 'protectedTemplates');
      if (value) field.setValue(value);
      modal.addLabelComponents(new LabelBuilder().setLabel(t(key)).setTextInputComponent(field));
    }
    await i.showModal(modal);
    const submission = await i.awaitModalSubmit({
      filter: modal => modal.customId === modalId && modal.user.id === deps.discordId,
      time: 120_000,
    }).catch(() => null);
    if (!submission) return true;
    await submission.deferUpdate();
    const maximum = submission.fields.getTextInputValue('maxUnits').trim();
    const reserve = submission.fields.getTextInputValue('reserveUnits').trim();
    const protectedTemplates = [...new Set(submission.fields.getTextInputValue('protectedTemplates')
      .toLowerCase().split(/[\s,]+/).filter(Boolean))];
    if (!/^\d{1,4}$/.test(maximum) || Number(maximum) < 1 || Number(maximum) > 1000
      || !/^\d{1,4}$/.test(reserve) || Number(reserve) > 1000
      || protectedTemplates.length > 50 || protectedTemplates.some(id => !/^(weapon|trap):[a-z0-9_]{1,120}$/.test(id))) {
      session.notice = { kind: 'error', text: t('invalidLimits') };
      return true;
    }
    patch = { maxUnits: Number(maximum), reserveUnits: Number(reserve), protectedTemplates };
  } else {
    if (i.isStringSelectMenu() && (BACKPACK_CATEGORIES as readonly string[]).includes(action)) {
      if (i.values.some(value => !(BACKPACK_RARITIES as readonly string[]).includes(value))) return false;
      patch = { [action as BackpackCategory]: [...new Set(i.values)] };
    } else if (i.isButton() && Object.hasOwn(presets, action)) {
      const preset = presets[action as keyof typeof presets];
      patch = { weapons: [...preset.weapons], traps: [...preset.traps] };
    } else if (i.isButton() && action === 'onlyNew') {
      patch = { onlyNewTemplates: deps.state.backpack?.onlyNewTemplates === false };
    } else return false;
    await i.deferUpdate();
  }
  const activates = session.activateBackpackOnSelection && (patch.weapons?.length || patch.traps?.length);
  if (activates) patch.isActive = true;
  await updateBackpackSettings(deps.discordId, deps.accountId, patch);
  if (activates) session.activateBackpackOnSelection = false;
  session.notice = { kind: 'success', text: translate('dashboard.saved', deps.lang) };
  return true;
}
