/**
 * TICKET HANDLER EVENT
 * Persistent handler for ticket system interactions:
 * - ticket_open         → shows language selection (ephemeral)
 * - ticket_lang_XX      → shows topic select in that language (ephemeral)
 * - ticket_create_TOPIC → creates the ticket channel
 * - ticket_close        → closes the ticket (staff only)
 */

import {
  Events,
  ButtonInteraction,
  StringSelectMenuInteraction,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ChannelType,
  OverwriteType,
  PermissionFlagsBits,
  type Guild,
  type OverwriteResolvable,
  TextChannel,
  MessageFlags,
  AttachmentBuilder,
} from 'discord.js';
import { log } from '#helpers/core/logger.ts';
import { getEmoji, getEmojiButtonComponent, getEmojiCdnUrl, EMOJI_IDS } from '#helpers/core/emojis.ts';
import { EMBED_COLORS } from '#helpers/core/embedHelper.ts';
import Ticket from '#models/Ticket.ts';
import { TICKET_TRANSLATIONS, type TicketLang } from '#helpers/discord/tickets/ticketTranslations.ts';
import {
  ACTIVE_PLAN_IDS,
  LIFETIME_PRICE_EUR,
  MONTHLY_DISCOUNT_FROM_MONTH,
  PLAN_DURATION_DAYS,
  PLAN_MONTHS,
  PLAN_PRICE_EUR,
  resolvePlanId,
  type PremiumPlanId,
} from '#helpers/discord/tickets/premiumTicketCatalog.ts';
import { isSupportedLanguage } from '#helpers/locales/languages.ts';
import { generateTranscriptHtml } from '#helpers/discord/tickets/transcriptGenerator.ts';
import { isPremiumCheckBypassed } from '#helpers/core/client/premium.ts';
import { createTicketCheckout, TicketCheckoutError, type TicketPayProvider } from '../../../services/premiumCheckoutWebClient.ts';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';

const TICKET_STAFF_ROLES = (process.env.TICKET_STAFF_ROLES ?? '').split(',').map(id => id.trim()).filter(Boolean);
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID ?? '';
const TICKET_LOG_CHANNEL_ID = process.env.TICKET_LOG_CHANNEL_ID ?? '';
const DEVELOPER_IDS = (process.env.DEVELOPER_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean);

async function buildTicketPermissionOverwrites(
  guild: Guild,
  userId: string,
  botId: string,
): Promise<{ overwrites: OverwriteResolvable[]; validStaffRoles: string[] }> {
  if (TICKET_STAFF_ROLES.length > 0 && guild.roles.cache.size <= 1) {
    await guild.roles.fetch().catch(() => null);
  }
  const validStaffRoles = TICKET_STAFF_ROLES.filter((roleId) => guild.roles.cache.has(roleId));

  const overwrites: OverwriteResolvable[] = [
    { id: guild.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: userId,
      type: OverwriteType.Member,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
    {
      id: botId,
      type: OverwriteType.Member,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
    ...validStaffRoles.map((roleId): OverwriteResolvable => ({
      id: roleId,
      type: OverwriteType.Role,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    })),
  ];

  return { overwrites, validStaffRoles };
}

type TopicKey = 'premium' | 'bot_support' | 'server_issues' | 'other';
const TOPICS: TopicKey[] = ['premium', 'bot_support', 'server_issues', 'other'];
const TOPIC_EMOJIS: Record<TopicKey, string> = {
  premium: '⭐',
  bot_support: '🤖',
  server_issues: '🛡️',
  other: '📝',
};

const PAYMENT_LOG_CHANNEL_ID = '1489018783522885762';

// ─── Helpers ─────────────────────────────────────────────

function isStaff(memberRoles: string[]): boolean {
  return memberRoles.some(r => TICKET_STAFF_ROLES.includes(r));
}

// ─── Event ───────────────────────────────────────────────

const event: BotEvent<'interactionCreate'> = {
  name: Events.InteractionCreate,
  once: false,

  async execute(client: ExtendedClient, interaction) {
    // ─── Button handling ─────────────────────────
    if (interaction.isButton()) {
      const btn = interaction as ButtonInteraction;

      // Panel language buttons → show topic select (ticket_lang_XX)
      if (btn.customId.startsWith('ticket_lang_')) {
        const lang = btn.customId.replace('ticket_lang_', '');
        if (isSupportedLanguage(lang) && TICKET_TRANSLATIONS[lang]) {
          return handleTopicSelect(btn, lang);
        }
      }

      // Fraud-proof direct payment buttons inside premium tickets
      if (btn.customId === 'ticket_pay_polar' || btn.customId === 'ticket_pay_paypal' || btn.customId === 'ticket_pay_crypto') {
        return handleTicketPaymentButton(client, btn);
      }

      // Close ticket button
      if (btn.customId === 'ticket_close') {
        return handleCloseTicket(client, btn);
      }

      return;
    }

    // ─── Select menu handling ────────────────────
    if (interaction.isStringSelectMenu()) {
      const select = interaction as StringSelectMenuInteraction;

      // Topic selection → create ticket (or show premium plan selector)
      if (select.customId.startsWith('ticket_topic_')) {
        const lang = select.customId.replace('ticket_topic_', '') as TicketLang;
        const topic = select.values[0] as TopicKey;

        // Premium topic → show plan selector directly
        if (topic === 'premium') {
          if (isPremiumCheckBypassed()) {
            return void await select.reply({
              content: `ℹ️ El sistema premium se encuentra temporalmente desactivado y todas las funciones son 100% gratuitas para todos los usuarios. No es necesario adquirir ningún plan en este momento.`,
              flags: MessageFlags.Ephemeral,
            });
          }
          return handlePremiumPlanSelect(client, select, lang);
        }

        return handleCreateTicket(client, select, lang, topic);
      }

      // Language selector inside the #support ticket panel → open topic select in chosen language
      if (select.customId === 'ticket_panel_lang_select') {
        const lang = select.values[0];
        if (isSupportedLanguage(lang) && TICKET_TRANSLATIONS[lang]) {
          return handleTopicSelect(select, lang);
        }
        return;
      }

      // Crypto coin selection inside a premium ticket
      if (select.customId === 'ticket_pay_coin') {
        return handleTicketCryptoCoinSelect(client, select);
      }

      if (select.customId.startsWith('ticket_premium_plan_')) {
        if (isPremiumCheckBypassed()) {
          return void await select.reply({
            content: `ℹ️ El sistema premium se encuentra temporalmente desactivado y todas las funciones son 100% gratuitas para todos los usuarios.`,
            flags: MessageFlags.Ephemeral,
          });
        }
        const lang = select.customId.replace('ticket_premium_plan_', '');
        if (!isSupportedLanguage(lang)) return;
        const planId = resolvePlanId(select.values[0]);
        if (!planId) return;
        return handleCreatePremiumTicket(client, select, lang, planId);
      }

      // Backward compatibility for in-flight legacy 2-step selectors
      if (select.customId.startsWith('ticket_premium_tier_')) {
        if (isPremiumCheckBypassed()) {
          return void await select.reply({
            content: `ℹ️ El sistema premium se encuentra temporalmente desactivado y todas las funciones son 100% gratuitas para todos los usuarios.`,
            flags: MessageFlags.Ephemeral,
          });
        }
        const lang = select.customId.replace('ticket_premium_tier_', '');
        if (!isSupportedLanguage(lang)) return;
        return handlePremiumPlanSelect(client, select, lang);
      }

      if (select.customId.startsWith('ticket_premium_period_')) {
        if (isPremiumCheckBypassed()) {
          return void await select.reply({
            content: `ℹ️ El sistema premium se encuentra temporalmente desactivado y todas las funciones son 100% gratuitas para todos los usuarios.`,
            flags: MessageFlags.Ephemeral,
          });
        }
        const rest = select.customId.replace('ticket_premium_period_', '');
        const sep = rest.lastIndexOf('_');
        if (sep <= 0) return;
        const lang = rest.slice(0, sep);
        const tier = rest.slice(sep + 1);
        if (!isSupportedLanguage(lang)) return;
        const period = select.values[0];
        const planId = resolvePlanId(`${tier}_${period}`) ?? (period === 'monthly' ? 'premium_monthly' : 'premium_lifetime');
        return handleCreatePremiumTicket(client, select, lang, planId);
      }

      return;
    }
  },
};

// ─── Panel language button → show topic select (ephemeral) ─────

async function handleTopicSelect(btn: ButtonInteraction | StringSelectMenuInteraction, lang: TicketLang): Promise<void> {
  await btn.deferReply({ flags: MessageFlags.Ephemeral });

  const t = TICKET_TRANSLATIONS[lang];
  if (!t) return;

  const topicsList = isPremiumCheckBypassed()
    ? TOPICS.filter(topic => topic !== 'premium')
    : TOPICS;

  const topicMenu = new StringSelectMenuBuilder()
    .setCustomId(`ticket_topic_${lang}`)
    .setPlaceholder(t.selectPlaceholder)
    .addOptions(
      topicsList.map(topic =>
        new StringSelectMenuOptionBuilder()
          .setLabel(t.topics[topic].replace(/^[^\s]+\s/, '')) // Remove emoji prefix from label (set via .setEmoji)
          .setValue(topic)
          .setDescription(t.topicDescriptions[topic])
          .setEmoji(TOPIC_EMOJIS[topic])
      )
    );

  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(topicMenu);

  await btn.editReply({
    content: `**${t.flag} ${t.label}**`,
    components: [row],
  });
}

// ─── Premium topic → plan duration selector (ephemeral) ───

type TicketTranslation = (typeof TICKET_TRANSLATIONS)[TicketLang];

function premiumEmojiComponent(): { id: string; name: string } | string {
  return getEmojiButtonComponent('premium') ?? '⭐';
}

function formatPlanDurationLabel(t: TicketTranslation, planId: PremiumPlanId): string {
  const months = PLAN_MONTHS[planId];
  if (months === null) return t.premium.lifetime;
  if (months === 1) return t.premium.monthSingular;
  return t.premium.monthsPlural.replace('{n}', String(months));
}

function formatPlanDescription(t: TicketTranslation, planId: PremiumPlanId): string {
  const months = PLAN_MONTHS[planId];
  const price = PLAN_PRICE_EUR[planId];
  if (months === null) {
    return `${t.premium.lifetimeDesc.replace('{price}', String(LIFETIME_PRICE_EUR)).slice(0, 78)} · ${price}€`;
  }
  const days = PLAN_DURATION_DAYS[planId] ?? months * 30;
  const template = months >= MONTHLY_DISCOUNT_FROM_MONTH ? t.premium.monthDiscountDesc : t.premium.monthDesc;
  const base = template.replace('{days}', String(days)).replace('{n}', String(months));
  return `${base.slice(0, 78)} · ${price}€`;
}

function buildPremiumPlanMenu(lang: TicketLang, t: TicketTranslation): StringSelectMenuBuilder {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`ticket_premium_plan_${lang}`)
    .setPlaceholder(t.premium.planPlaceholder);

  const emoji = premiumEmojiComponent();
  for (const planId of ACTIVE_PLAN_IDS) {
    const label = `${formatPlanDurationLabel(t, planId)} · ${PLAN_PRICE_EUR[planId]}€`;
    const desc = formatPlanDescription(t, planId);
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(label.slice(0, 100))
        .setValue(planId)
        .setDescription(desc.slice(0, 100))
        .setEmoji(emoji),
    );
  }
  return menu;
}

async function handlePremiumPlanSelect(
  client: ExtendedClient,
  select: StringSelectMenuInteraction,
  lang: TicketLang,
): Promise<void> {
  const t = TICKET_TRANSLATIONS[lang];
  if (!t) {
    await select.reply({ content: 'Language not supported.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const premiumEmoji = getEmoji(client, 'premium');
  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(buildPremiumPlanMenu(lang, t));

  await select.update({
    content: `**${premiumEmoji} ${t.premium.selectPlan}**`,
    components: [row],
  }).catch(async (err) => {
    log.events.error({ err, lang }, '[ticketHandler] Premium plan selector failed');
    await select.reply({ content: `${getEmoji(client, 'error')} Could not show plan menu.`, flags: MessageFlags.Ephemeral }).catch(() => {});
  });
}

/**
 * The user's open ticket, if its channel still exists. A ticket whose channel was deleted by hand
 * is closed in the DB and does not count, so it cannot block opening a new one.
 */
async function findLiveOpenTicket(select: StringSelectMenuInteraction) {
  const guild = select.guild!;
  const open = await Ticket.find({ userId: select.user.id, guildId: guild.id, status: 'open' });
  for (const ticket of open) {
    const channel = await guild.channels.fetch(ticket.channelId).catch((err: any) => (err?.code === 10003 ? null : undefined));
    // undefined = Discord could not be reached: assume it still exists rather than allow duplicates
    if (channel !== null) return ticket;

    ticket.status = 'closed';
    ticket.closedBy = 'system:channel-deleted';
    ticket.closedAt = new Date();
    await ticket.save();
    log.bot.info({ ticketId: ticket._id, channelId: ticket.channelId, userId: select.user.id }, '[TICKETS] Open ticket had no channel — closed');
  }
  return null;
}

// ─── Premium plan selected → create premium ticket ──────

async function handleCreatePremiumTicket(
  client: ExtendedClient,
  select: StringSelectMenuInteraction,
  lang: TicketLang,
  planId: PremiumPlanId,
): Promise<void> {
  await select.deferUpdate();

  const t = TICKET_TRANSLATIONS[lang];
  if (!t || !select.guild) return;

  // Check if user already has an open ticket
  const existing = await findLiveOpenTicket(select);
  if (existing) {
    await select.editReply({ content: `${getEmoji(client, 'error')} ${t.alreadyOpen} → <#${existing.channelId}>`, components: [] });
    return;
  }

  // Build permission overwrites (explicit types + skip missing/deleted staff role IDs)
  const { overwrites: permissionOverwrites, validStaffRoles } = await buildTicketPermissionOverwrites(
    select.guild,
    select.user.id,
    client.user!.id,
  );

  const channelName = `premium-${select.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString(36)}`;

  let channel: TextChannel;
  try {
    channel = await select.guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: TICKET_CATEGORY_ID || undefined,
      permissionOverwrites,
    }) as TextChannel;
  } catch (err) {
    log.events.error({ err }, '[ticketHandler] Failed to create premium ticket channel');
    await select.editReply({ content: `${getEmoji(client, 'error')} Could not create ticket channel. Contact an admin.`, components: [] });
    return;
  }

  // Create DB entry with premium plan SKU
  await Ticket.create({
    channelId: channel.id,
    guildId: select.guild.id,
    userId: select.user.id,
    userTag: select.user.tag,
    topic: 'premium',
    premiumTier: 'premium',
    premiumPlan: planId,
    language: lang,
    status: 'open',
    messages: [],
  });

  // Update ephemeral reply
  await select.editReply({ content: `${getEmoji(client, 'success')} ${t.premium.welcomeTitle} → <#${channel.id}>`, components: [] });

  // Mention staff + user above the embed
  const rolePings = validStaffRoles.map(r => `<@&${r}>`).join(' ');
  if (rolePings) {
    try {
      await channel.send({ content: `${rolePings} <@${select.user.id}>` });
    } catch {}
  }

  // Premium welcome container (gold accent — EMBED_COLORS.info)
  const tierLabel = t.premium.tierName;
  const durationLabel = formatPlanDurationLabel(t, planId);
  const planLabel = `${tierLabel} · ${durationLabel}`;
  const descWithPlan = t.premium.welcomeDesc
    .replace('{tier}', tierLabel)
    .replace('{period}', durationLabel)
    .replace('{plan}', planLabel);
  const premiumEmoji = getEmoji(client, 'premium');
  const premiumThumbnail = getEmojiCdnUrl('premium')
    ?? `https://cdn.discordapp.com/emojis/${EMOJI_IDS.premium}.webp?size=128`;

  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info);

  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${premiumEmoji} ${t.premium.welcomeTitle}`)
      )
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(premiumThumbnail))
  );

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**${t.premium.tierLabel}:** ${tierLabel}\n**${t.premium.planLabel}:** ${durationLabel} (${PLAN_PRICE_EUR[planId]}€)\n\n${descWithPlan}\n\n${t.premium.webHint}\n\n${t.premium.paymentLinks}\n\n${t.premium.sendPayment}\n\n-# ${t.premium.staffHelp}\n-# ${t.premium.reviewNotice}`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# <@${select.user.id}> · <t:${Math.floor(Date.now() / 1000)}:f>`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  const payRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_pay_polar')
      .setLabel(`Card / Apple Pay / G Pay · ${PLAN_PRICE_EUR[planId]}€`)
      .setEmoji({ id: '1582896632477778071', name: 'pay_visa' })
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('ticket_pay_paypal')
      .setLabel(`PayPal · ${PLAN_PRICE_EUR[planId]}€`)
      .setEmoji({ id: '1582896617571225620', name: 'pay_paypal' })
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('ticket_pay_crypto')
      .setLabel(`Crypto · ${PLAN_PRICE_EUR[planId]}€`)
      .setEmoji({ id: '1582896606037147838', name: 'crypto_btc' })
      .setStyle(ButtonStyle.Secondary),
  );
  container.addActionRowComponents(payRow);

  const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_close')
      .setLabel(t.welcome.closeButton)
      .setStyle(ButtonStyle.Danger)
  );
  container.addActionRowComponents(closeRow);

  try {
    await channel.send({
      components: [container.toJSON() as any],
      flags: MessageFlags.IsComponentsV2,
    } as any);
  } catch (err) {
    log.events.error({ err }, '[ticketHandler] Failed to send premium welcome container');
  }

  log.events.info(
    { channelId: channel.id, userId: select.user.id, plan: planId, lang },
    '[ticketHandler] Premium ticket created',
  );
}

// ─── Topic selected → create ticket channel ─────────────

async function handleCreateTicket(
  client: ExtendedClient,
  select: StringSelectMenuInteraction,
  lang: TicketLang,
  topic: TopicKey,
): Promise<void> {
  await select.deferUpdate();

  const t = TICKET_TRANSLATIONS[lang];
  if (!t || !select.guild) return;

  // Check if user already has an open ticket
  const existing = await findLiveOpenTicket(select);
  if (existing) {
    await select.editReply({ content: `${getEmoji(client, 'error')} ${t.alreadyOpen} → <#${existing.channelId}>`, components: [] });
    return;
  }

  // Build permission overwrites
  const { overwrites: permissionOverwrites, validStaffRoles } = await buildTicketPermissionOverwrites(
    select.guild,
    select.user.id,
    client.user!.id,
  );

  // Create channel
  const channelName = `ticket-${select.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString(36)}`;

  let channel: TextChannel;
  try {
    channel = await select.guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: TICKET_CATEGORY_ID || undefined,
      permissionOverwrites,
    }) as TextChannel;
  } catch (err) {
    log.events.error({ err }, '[ticketHandler] Failed to create ticket channel');
    await select.editReply({ content: `${getEmoji(client, 'error')} Could not create ticket channel. Contact an admin.`, components: [] });
    return;
  }

  // Create DB entry
  const ticket = await Ticket.create({
    channelId: channel.id,
    guildId: select.guild.id,
    userId: select.user.id,
    userTag: select.user.tag,
    topic,
    language: lang,
    status: 'open',
    messages: [],
  });

  // Update ephemeral reply
  await select.editReply({ content: `${getEmoji(client, 'success')} ${t.welcome.title} → <#${channel.id}>`, components: [] });

  // Mention staff roles above the embed (so they get notified)
  const rolePings = validStaffRoles.map(r => `<@&${r}>`).join(' ');
  if (rolePings) {
    try {
      await channel.send({ content: `${rolePings} <@${select.user.id}>` });
    } catch {}
  }

  // Send welcome message in the ticket channel (Components V2) with close button inside
  const topicLabel = t.topics[topic];

  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## ${t.welcome.title}\n${t.welcome.description}\n\n**${t.welcome.topicLabel}:** ${topicLabel}`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# <@${select.user.id}> · <t:${Math.floor(Date.now() / 1000)}:f>`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  // Close button inside the container
  const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_close')
      .setLabel(t.welcome.closeButton)
      .setStyle(ButtonStyle.Danger)
  );
  container.addActionRowComponents(closeRow);

  try {
    await channel.send({
      components: [container.toJSON() as any],
      flags: MessageFlags.IsComponentsV2,
    } as any);
  } catch (err) {
    log.events.error({ err }, '[ticketHandler] Failed to send welcome container');
  }

  log.events.info(
    { channelId: channel.id, userId: select.user.id, topic, lang },
    '[ticketHandler] Ticket created',
  );
}

// ─── Close ticket ────────────────────────────────────────

async function handleCloseTicket(client: ExtendedClient, btn: ButtonInteraction): Promise<void> {
  if (!btn.guild || !btn.member) return;
  await btn.deferReply();

  // Check if staff or developer
  const memberRoles = (btn.member.roles as any)?.cache?.map((r: any) => r.id) ?? [];
  const canClose = isStaff(memberRoles) || DEVELOPER_IDS.includes(btn.user.id);

  const ticket = await Ticket.findOne({ channelId: btn.channelId, status: 'open' });
  if (!ticket) {
    await btn.editReply({ content: `${getEmoji(client, 'error')} No open ticket found for this channel.` });
    return;
  }

  const t = TICKET_TRANSLATIONS[ticket.language as TicketLang] ?? TICKET_TRANSLATIONS.en;

  if (!canClose) {
    await btn.editReply({ content: `${getEmoji(client, 'error')} ${t.noPermission}` });
    return;
  }

  // Mark as closed
  ticket.status = 'closed';
  ticket.closedBy = btn.user.id;
  ticket.closedAt = new Date();
  await ticket.save();

  await btn.editReply({ content: `🔒 ${t.ticketClosed}` });

  // Generate transcript
  const closerTag = btn.user.tag;
  const html = generateTranscriptHtml(ticket, closerTag);
  const buffer = Buffer.from(html, 'utf-8');
  const attachment = new AttachmentBuilder(buffer, { name: `transcript-${ticket.userId}-${ticket.channelId}.html` });

  const SUPPORT_TICKET_URL = 'https://discord.com/channels/810129117260283915/1444045152363483278';

  // Send transcript HTML to log channel
  if (TICKET_LOG_CHANNEL_ID) {
    try {
      const logChannel = await client.channels.fetch(TICKET_LOG_CHANNEL_ID) as TextChannel | null;
      if (logChannel?.isTextBased()) {
        const logContainer = new ContainerBuilder()
          .setAccentColor(EMBED_COLORS.info);

        logContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `## Ticket Transcript\n**Opened by:** <@${ticket.userId}> (${escapeMarkdown(ticket.userTag)})\n**Closed by:** <@${btn.user.id}> (${escapeMarkdown(closerTag)})\n**Topic:** ${ticket.topic}\n**Messages:** ${ticket.messages.length}\n**Created:** <t:${Math.floor(ticket.createdAt.getTime() / 1000)}:F>\n**Closed:** <t:${Math.floor((ticket.closedAt?.getTime() ?? Date.now()) / 1000)}:F>`
          )
        );

        // Components V2 and files cannot be in the same message — send separately
        await (logChannel as TextChannel).send({
          components: [logContainer.toJSON() as any],
          flags: MessageFlags.IsComponentsV2,
        } as any);

        await (logChannel as TextChannel).send({ files: [attachment] });
      }
    } catch (err) {
      log.events.error({ err }, '[ticketHandler] Failed to send transcript to log channel');
    }
  }

  // DM the user (text + support link, no HTML file)
  try {
    const user = await client.users.fetch(ticket.userId);
    await user.send({
      content: `${t.closed.dm}\n${SUPPORT_TICKET_URL}`,
    });
  } catch (err) {
    log.events.warn({ err, userId: ticket.userId }, '[ticketHandler] Could not DM user');
  }

  log.events.info(
    { channelId: btn.channelId, closedBy: btn.user.id, userId: ticket.userId },
    '[ticketHandler] Ticket closed',
  );

  // Delete channel after a short delay
  setTimeout(async () => {
    try {
      const ch = await client.channels.fetch(btn.channelId!);
      if (ch) await ch.delete();
    } catch (err) {
      log.events.warn({ err }, '[ticketHandler] Could not delete ticket channel');
    }
  }, 5000);
}

// ─── Fraud-proof ticket payment links (Polar / PayPal / Crypto) ─

const TICKET_CRYPTO_COINS = [
  { code: 'sol', label: 'SOL · Solana', emoji: { id: '1582896619764842546', name: 'crypto_sol' } },
  { code: 'ltc', label: 'LTC · Litecoin', emoji: { id: '1582896612869406761', name: 'crypto_ltc' } },
  { code: 'usdcspl', label: 'USDC · Solana', emoji: { id: '1582896626232725575', name: 'crypto_usdc' } },
  { code: 'usdcmatic', label: 'USDC · Polygon', emoji: { id: '1582896626232725575', name: 'crypto_usdc' } },
  { code: 'usdttrc20', label: 'USDT · TRC20', emoji: { id: '1582896629974040596', name: 'crypto_usdt' } },
  { code: 'trx', label: 'TRX · TRON', emoji: { id: '1582896624303345684', name: 'crypto_trx' } },
  { code: 'btc', label: 'BTC · Bitcoin', emoji: { id: '1582896606037147838', name: 'crypto_btc' } },
  { code: 'eth', label: 'ETH · Ethereum', emoji: { id: '1582896608146886848', name: 'crypto_eth' } },
] as const;

async function handleTicketPaymentButton(
  client: ExtendedClient,
  btn: ButtonInteraction,
): Promise<void> {
  if (!btn.channelId || !btn.guildId) return;

  const ticket = await Ticket.findOne({
    channelId: btn.channelId,
    topic: 'premium',
    status: 'open',
  });
  if (!ticket) {
    await btn.reply({ content: `${getEmoji(client, 'error')} This ticket is not an open premium ticket.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  // Strictly only the ticket owner can generate payment links bound to their Discord ID.
  if (btn.user.id !== ticket.userId) {
    await btn.reply({ content: `${getEmoji(client, 'error')} Only the ticket owner (<@${ticket.userId}>) can use these payment buttons.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const planId = ticket.premiumPlan ? resolvePlanId(ticket.premiumPlan) : null;
  if (!planId) {
    await btn.reply({ content: `${getEmoji(client, 'error')} Plan could not be resolved. Please pay at https://glowhaven.site/premium.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  if (btn.customId === 'ticket_pay_crypto') {
    const coinMenu = new StringSelectMenuBuilder()
      .setCustomId('ticket_pay_coin')
      .setPlaceholder('Select cryptocurrency…')
      .addOptions(
        TICKET_CRYPTO_COINS.map((c) =>
          new StringSelectMenuOptionBuilder().setLabel(c.label).setValue(c.code).setEmoji(c.emoji),
        ),
      );
    await btn.reply({
      content: `Select the cryptocurrency you want to pay **${PLAN_PRICE_EUR[planId]}€** with:`,
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(coinMenu)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await btn.deferReply({ flags: MessageFlags.Ephemeral });

  const provider: TicketPayProvider = btn.customId === 'ticket_pay_paypal' ? 'paypal' : 'polar';
  try {
    const checkout = await createTicketCheckout({
      discordId: ticket.userId,
      discordTag: btn.user.tag,
      planId,
      provider,
      ticketChannelId: ticket.channelId,
    });

    if (!checkout.checkoutUrl) {
      throw new Error('Missing checkoutUrl');
    }

    const label = provider === 'paypal'
      ? `Pay ${checkout.priceEUR}€ with PayPal`
      : `Pay ${checkout.priceEUR}€ (Card / Apple Pay / G Pay)`;

    const linkRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel(label)
        .setStyle(ButtonStyle.Link)
        .setURL(checkout.checkoutUrl),
    );

    await btn.editReply({
      content:
        `Your personal payment link for **${checkout.planLabel} (${checkout.priceEUR}€)** is ready.\n` +
        `• Linked automatically to <@${ticket.userId}> (ref \`${checkout.code}\`)\n` +
        `• **No screenshot needed.** Premium activates automatically seconds after payment.`,
      components: [linkRow],
    });
  } catch (err) {
    const msg = err instanceof TicketCheckoutError ? err.message : 'Could not create payment link. Please pay at https://glowhaven.site/premium.';
    log.events.error({ err, userId: ticket.userId, provider }, '[ticketHandler] Ticket checkout creation failed');
    await btn.editReply({ content: `${getEmoji(client, 'error')} ${msg}`, components: [] });
  }
}

async function handleTicketCryptoCoinSelect(
  client: ExtendedClient,
  select: StringSelectMenuInteraction,
): Promise<void> {
  if (!select.channelId || !select.guildId) return;

  const ticket = await Ticket.findOne({
    channelId: select.channelId,
    topic: 'premium',
    status: 'open',
  });
  if (!ticket || select.user.id !== ticket.userId) {
    await select.reply({ content: `${getEmoji(client, 'error')} Only the ticket owner can pay in this ticket.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const planId = ticket.premiumPlan ? resolvePlanId(ticket.premiumPlan) : null;
  if (!planId) return;

  await select.deferUpdate();

  const coinCode = select.values[0];
  try {
    const payment = await createTicketCheckout({
      discordId: ticket.userId,
      discordTag: select.user.tag,
      planId,
      provider: 'nowpayments',
      payCurrency: coinCode,
      ticketChannelId: ticket.channelId,
    });

    await select.editReply({
      content: [
        `### ${payment.coinSymbol} Payment · ${payment.planLabel} (${payment.priceEUR}€)`,
        `**Network:** \`${payment.coinNetwork}\``,
        `**Send exact amount:**`,
        `\`\`\`${payment.payAmount} ${payment.coinSymbol}\`\`\``,
        `**To address:**`,
        `\`\`\`${payment.payAddress}\`\`\``,
        `-# Ref \`${payment.code}\` · Premium activates automatically once confirmed on-chain (no screenshot needed).`,
      ].join('\n'),
      components: [],
    });
  } catch (err) {
    const msg = err instanceof TicketCheckoutError ? err.message : 'Could not generate crypto payment.';
    log.events.error({ err, userId: ticket.userId, coinCode }, '[ticketHandler] Ticket crypto checkout failed');
    await select.editReply({ content: `${getEmoji(client, 'error')} ${msg}`, components: [] });
  }
}

// ─── Utils ───────────────────────────────────────────────

function escapeMarkdown(text: string): string {
  return text.replace(/([*_~`|\\])/g, '\\$1');
}

export default event;
