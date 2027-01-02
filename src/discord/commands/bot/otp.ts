import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SlashCommandBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import OtpMailbox from '#models/OtpMailbox.ts';
import { hasPaidPremium } from '#helpers/core/client/premium.ts';
import { EMBED_COLORS, PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import { getEmoji, getLoadingEmoji, getSuccessEmoji } from '#helpers/core/emojis.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import { log } from '#helpers/core/logger.ts';

const OTP_DOMAIN = (process.env.OTP_DOMAIN || 'otp.glowhaven.site').trim().toLowerCase();
const WEB_INTERNAL_URL = (process.env.WEB_INTERNAL_URL || 'http://web:3000').replace(/\/+$/, '');
const MAX_PREMIUM_MAILBOXES = Math.max(1, Number(process.env.OTP_MAX_MAILBOXES_PREMIUM) || 25);
const WAIT_TIMEOUT_MS = 600_000;
const POLL_INTERVAL_MS = 3_000;
const ALIAS_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,253}$/;

interface ClaimedOtp {
  email: string;
  code: string;
  from: string;
  receivedAt: number;
}

function generateAlias(): string {
  const bytes = crypto.randomBytes(10);
  let local = '';
  for (let i = 0; i < bytes.length; i++) {
    local += ALIAS_ALPHABET[bytes[i] % ALIAS_ALPHABET.length];
  }
  return `${local}@${OTP_DOMAIN}`;
}

async function createUniqueMailbox(discordId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const email = generateAlias();
    try {
      await OtpMailbox.create({ discordId, email });
      return email;
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }
  }
  throw new Error('Could not generate a unique OTP email address');
}

async function claimOtp(email: string): Promise<ClaimedOtp | null> {
  const secret = process.env.GLOW_INTERNAL_API_SECRET?.trim() || '';
  const url = `${WEB_INTERNAL_URL}/internal/otp/claim?email=${encodeURIComponent(email)}`;
  const headers: Record<string, string> = {};
  if (secret) headers.authorization = `Bearer ${secret}`;

  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status === 204) return null;
  if (!res.ok) {
    throw new Error(`OTP claim HTTP ${res.status}`);
  }
  const data = (await res.json()) as Partial<ClaimedOtp>;
  if (typeof data.code !== 'string' || !/^\d{6}$/.test(data.code)) return null;
  return {
    email: typeof data.email === 'string' ? data.email : email,
    code: data.code,
    from: typeof data.from === 'string' ? data.from : 'epicgames.com',
    receivedAt: typeof data.receivedAt === 'number' ? data.receivedAt : Date.now(),
  };
}

function formatSender(rawFrom: string): string {
  const cleaned = rawFrom.trim().toLowerCase().replace(/^.*<|>$/g, '');
  const at = cleaned.indexOf('@');
  if (at === -1) return cleaned.slice(0, 48) || 'epicgames.com';
  const local = cleaned.slice(0, at);
  const domain = cleaned.slice(at + 1);
  // Strip SES/bounce UUID local-parts (e.g. 010001a2d685de59-...-000000@mail.acct-auth.epicgames.com)
  if (local.length > 24 || /[0-9a-f]{8}-[0-9a-f]{4}/i.test(local)) {
    return domain;
  }
  return cleaned;
}

function buildPanel(color: number, content: string, footer?: string): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  if (footer) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));
  }
  return container;
}

async function editV2(interaction: ChatInputCommandInteraction, container: ContainerBuilder): Promise<void> {
  await interaction.editReply({
    components: [container.toJSON() as any],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  } as any);
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('otp')
    .setDescription('Create a private OTP email or wait for a 6-digit Epic OTP code')
    .setNameLocalizations(buildDiscordLocalizations('otp.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('otp.cmd._1'))
    .addStringOption((opt) =>
      opt
        .setName('email')
        .setDescription('Optional: one of your own OTP emails to check or wait on')
        .setNameLocalizations(buildDiscordLocalizations('otp.cmd.options.email.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('otp.cmd.options.email._1'))
        .setRequired(false)
        .setAutocomplete(true),
    ) as unknown as SlashCommandBuilder,

  nodefer: true,
  premPaid: true,

  async autocomplete(interaction: AutocompleteInteraction): Promise<void> {
    try {
      const focused = interaction.options.getFocused().trim().toLowerCase();
      const mailboxes = await OtpMailbox.find({ discordId: interaction.user.id })
        .sort({ createdAt: -1 })
        .limit(25)
        .lean();
      const filtered = focused
        ? mailboxes.filter((m) => m.email.toLowerCase().includes(focused))
        : mailboxes;
      await interaction.respond(
        filtered.slice(0, 25).map((m) => ({ name: m.email, value: m.email })),
      );
    } catch {
      await interaction.respond([]).catch(() => {});
    }
  },

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const t = (key: string, replacements?: Record<string, string | number>) =>
      translateForUser(userId, `otp.${key}`, replacements, locale);

    const requestedEmail = interaction.options.getString('email')?.trim().toLowerCase() || '';
    const premEmoji = getEmoji(interaction.client, 'premium');
    const okEmoji = getSuccessEmoji(interaction.client, true);
    const timerEmoji = getEmoji(interaction.client, 'timer');
    const loadingEmoji = getLoadingEmoji(interaction.client, true);
    const errEmoji = getEmoji(interaction.client, 'error');
    const alertEmoji = getEmoji(interaction.client, 'alert');

    try {
      const isPremium = await hasPaidPremium(userId);
      if (!isPremium) {
        await editV2(
          interaction,
          buildPanel(EMBED_COLORS.warning, `${premEmoji} ${await t('premiumOnly')}`),
        );
        return;
      }

      let targetEmail = '';
      let created = false;

      if (requestedEmail) {
        if (!EMAIL_RE.test(requestedEmail)) {
          await editV2(
            interaction,
            buildPanel(EMBED_COLORS.error, `${errEmoji} ${await t('invalidEmail')}`),
          );
          return;
        }
        const owned = await OtpMailbox.findOne({ email: requestedEmail, discordId: userId }).lean();
        if (!owned) {
          await editV2(
            interaction,
            buildPanel(EMBED_COLORS.error, `${errEmoji} ${await t('notOwner')}`),
          );
          return;
        }
        targetEmail = owned.email;
      } else {
        const count = await OtpMailbox.countDocuments({ discordId: userId });
        if (count >= MAX_PREMIUM_MAILBOXES) {
          await editV2(
            interaction,
            buildPanel(
              EMBED_COLORS.warning,
              `${alertEmoji} **${await t('limitTitle')}** (\`${count}/${MAX_PREMIUM_MAILBOXES}\`)\n` +
              `> ${await t('limitHint')}`,
            ),
          );
          return;
        }
        targetEmail = await createUniqueMailbox(userId);
        created = true;
      }

      const [headerTitle, emailLabel, waitingBody, footer] = await Promise.all([
        t(created ? 'createdTitle' : 'waitingTitle'),
        t('emailLabel'),
        t('waitingBody'),
        t('footer'),
      ]);

      const waitingContainer = new ContainerBuilder()
        .setAccentColor(PREMIUM_GOLD)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### ${premEmoji} ${headerTitle}\n` +
            `**${emailLabel}:** \`${targetEmail}\``,
          ),
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `> ${loadingEmoji} ${waitingBody}\n` +
            `-# ${footer}`,
          ),
        );
      await editV2(interaction, waitingContainer);

      const deadline = Date.now() + WAIT_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const otp = await claimOtp(targetEmail);
        if (otp) {
          const unix = Math.floor(otp.receivedAt / 1000);
          const [receivedTitle, codeLabel, fromLabel] = await Promise.all([
            t('receivedTitle'),
            t('codeLabel'),
            t('fromLabel'),
          ]);
          const doneContainer = new ContainerBuilder()
            .setAccentColor(PREMIUM_GOLD)
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `### ${okEmoji} ${receivedTitle}\n` +
                `> **${emailLabel}:** \`${otp.email}\`\n` +
                `> **${codeLabel}:** **\`${otp.code}\`**`,
              ),
            )
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `-# ${fromLabel}: \`${formatSender(otp.from)}\` | <t:${unix}:R> | ${footer}`,
              ),
            );
          await editV2(interaction, doneContainer);
          return;
        }
        await delay(POLL_INTERVAL_MS);
      }

      const [timeoutTitle, timeoutBody] = await Promise.all([
        t('timeoutTitle'),
        t('timeoutBody', { email: targetEmail }),
      ]);
      await editV2(
        interaction,
        buildPanel(
          EMBED_COLORS.warning,
          `### ${timerEmoji} ${timeoutTitle}\n` +
          `**${emailLabel}:** \`${targetEmail}\`\n` +
          `> ${timeoutBody}`,
          footer,
        ),
      );
    } catch (err) {
      log.commands.error({ error: err instanceof Error ? err.message : String(err) }, '[OTP] Command failed');
      await editV2(
        interaction,
        buildPanel(EMBED_COLORS.error, `${errEmoji} ${await t('serviceError')}`),
      ).catch(() => {});
    }
  },
};

export default command;
