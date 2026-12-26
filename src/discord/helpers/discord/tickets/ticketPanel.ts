import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type Client,
} from 'discord.js';
import { PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { SUPPORTED_LANGUAGES } from '#helpers/locales/languages.ts';
import { PANEL_VERSIONS, syncChannelPanels } from '../guild/panelSync.ts';
import { TICKET_TRANSLATIONS, type TicketLang } from './ticketTranslations.ts';

/** Support ticket panel channel (#support). */
export const TICKET_PANEL_CHANNEL_ID = '1444045152363483278';
/** Premium info channel (#premium-info). */
export const PREMIUM_INFO_CHANNEL_ID = '1451337495680782367';
export const PREMIUM_WEB_URL = 'https://glowhaven.site/premium';
export const TICKET_PANEL_LANG_SELECT_ID = 'ticket_panel_lang_select';

/** Application emojis uploaded to the GLOW Discord app (1305273926229950465). */
export const PAY_EMOJIS = {
  visa: '<:pay_visa:1582896632477778071>',
  mastercard: '<:pay_mastercard:1582896615298044006>',
  applepay: '<:pay_applepay:1582896603600134304>',
  googlepay: '<:pay_googlepay:1582896610805940275>',
  paypal: '<:pay_paypal:1582896617571225620>',
  sol: '<:crypto_sol:1582896619764842546>',
  ltc: '<:crypto_ltc:1582896612869406761>',
  usdc: '<:crypto_usdc:1582896626232725575>',
  usdt: '<:crypto_usdt:1582896629974040596>',
  trx: '<:crypto_trx:1582896624303345684>',
  btc: '<:crypto_btc:1582896606037147838>',
  eth: '<:crypto_eth:1582896608146886848>',
} as const;

export function buildTicketPanelMessages(botAvatar: string, headerEmoji: string): ContainerBuilder[][] {
  const card = new ContainerBuilder().setAccentColor(PREMIUM_GOLD);

  card.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `## ${headerEmoji} Support Center\n` +
          `Need help or have a question? Open a private ticket and our team will assist you in your language.`,
        ),
      )
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(botAvatar)),
  );

  card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  card.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        `> **Bot Support:** help with commands, Epic accounts, or automations`,
        `> **Server Issues:** report bugs, members, or server problems`,
        `> **Glow Premium:** check plans & perks in <#${PREMIUM_INFO_CHANNEL_ID}> or buy at [**glowhaven.site/premium**](${PREMIUM_WEB_URL})`,
        `> **Other:** anything else we can help you with`,
      ].join('\n'),
    ),
  );

  const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_lang_en')
      .setLabel('Open Ticket')
      .setEmoji('🎫')
      .setStyle(ButtonStyle.Primary),
  );

  const langMenu = new StringSelectMenuBuilder()
    .setCustomId(TICKET_PANEL_LANG_SELECT_ID)
    .setPlaceholder('🌍 Choose another language…')
    .addOptions(
      (SUPPORTED_LANGUAGES as readonly TicketLang[]).map((lang) => {
        const t = TICKET_TRANSLATIONS[lang];
        return new StringSelectMenuOptionBuilder()
          .setLabel(`${t.label} · ${t.panelButton}`)
          .setValue(lang)
          .setDescription(t.panelDescription.slice(0, 100))
          .setEmoji(t.flag);
      }),
    );
  const langRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(langMenu);

  return [[card, btnRow as unknown as ContainerBuilder, langRow as unknown as ContainerBuilder]];
}

export async function syncSupportTicketPanel(client: Client): Promise<void> {
  if (!client.user) return;

  const channel = await client.channels.fetch(TICKET_PANEL_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) return;

  const botAvatar = client.user.displayAvatarURL({ size: 256 });
  const headerEmoji = getEmoji(client, 'discord');

  await syncChannelPanels({
    channel: channel as never,
    clientUserId: client.user.id,
    version: PANEL_VERSIONS.support,
    logTag: 'SUPPORT_PANEL',
    buildMessages: () => buildTicketPanelMessages(botAvatar, headerEmoji),
  });
}
