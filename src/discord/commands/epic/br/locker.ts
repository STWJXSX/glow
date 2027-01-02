import { lockerFormatOption, readLockerFormat } from '#helpers/commands/br/lockerFormatOption.ts';
import {
  buildLockerPanel, lockerText, mergeSelection, type LockerPanelView,
} from '#helpers/commands/br/lockerPanel.ts';
import {
  AttachmentBuilder,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { buildDiscordLocalizations, translate, translateForUser, getUserLanguage } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { generarEmbedError } from '#helpers/core/generarEmbedError.ts';
import { getMainAccountAuthor, type AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import {
  isR2TempUploadConfigured,
  uploadTempImageToR2,
} from '#helpers/core/cloudflare/r2TempUpload.ts';
import { isDiscordPayloadTooLargeError } from '#helpers/discord/payloadErrors.ts';
import {
  fetchAthenaProfile,
  generateLockerForAccount,
  generateMostUsedForAccount,
  LOCKER_IMAGE_FILE_NAME,
  summarizeLocker,
} from '#managers/images/br/index.ts';
import { MOST_USED_FILE_NAME } from '#managers/images/br/locker/lockerMostUsed.ts';
import { log } from '#helpers/core/logger.ts';
import { createEmbed, type EmbedStyle } from '#helpers/core/embedHelper.ts';

interface EpicAccount { displayName?: string | null; accountId: string; accessToken: string }

/** Translation key of the message for a failed image. */
function lockerErrorKey(reason: string): 'noMatch' | 'tooLarge' | 'failed' {
  if (reason === 'No cosmetics match the filters' || reason === 'No se encontraron cosméticos') return 'noMatch';
  return /heap|memory|alloc|pixel|dimension|too large|webpsave|wbuffer_write|unable to encode/i.test(reason)
    ? 'tooLarge' : 'failed';
}

/** Epic's usage counters start here. */
const USAGE_SINCE = new Date('2026-10-15T00:00:00Z');

function resolveDisplayName(account: Pick<EpicAccount, 'displayName' | 'accountId'>, authorData: AuthorData | null): string {
  const name = account.displayName?.trim();
  if (name && name !== "IDK" && name !== "Unknown") return name;
  return authorData?.name && authorData.name !== "Cuenta main" ? authorData.name : account.accountId;
}

async function handleGenerate(
  button: ButtonInteraction,
  view: LockerPanelView,
  account: EpicAccount,
  format: ReturnType<typeof readLockerFormat>,
): Promise<void> {
  await button.deferUpdate();
  const { lang, filters } = view;
  const show = async (style: EmbedStyle, content: string, imageUrl?: string, file?: AttachmentBuilder) =>
    button.editReply(await buildLockerPanel(view, {
      style, content, ...(imageUrl ? { imageUrl } : {}), ...(file ? { file } : {}),
    }));
  const fail = (key: 'noMatch' | 'tooLarge' | 'failed') => show('error', `❌ ${lockerText(lang, key)}`);

  let itemCount = 0;
  try {
    // Avoid a second inventory query and skip the extra Discord edit on fast hits.
    let status: Promise<unknown> | undefined;
    const timer = setTimeout(() => {
      if (!itemCount) return;
      status = buildLockerPanel(view, {
        style: 'info',
        content: `${getEmoji(button.client, 'loading')} ${translate('gateway.progress.lockerGenerating', lang, { time: '', count: itemCount })}`,
      }).then((message) => button.editReply({ ...message, components: [] })).catch(() => undefined);
    }, 1200);
    const result = await generateLockerForAccount({
      accountId: account.accountId,
      accessToken: account.accessToken,
      displayName: view.displayName,
      lang,
      filters,
      format,
      onPrepared: async (count) => { itemCount = count; },
      discordUserId: button.user.id,
    }).finally(() => clearTimeout(timer));
    await status;

    if (!result.success || !result.buffer) {
      const reason = result.error ?? 'unknown';
      log.commands.error(
        { error: reason, items: itemCount, filters, accountId: account.accountId },
        'Locker generateLockerForAccount returned failure',
      );
      await fail(lockerErrorKey(reason));
      return;
    }

    const image = result.buffer;
    const fileName = result.fileName || LOCKER_IMAGE_FILE_NAME;
    const sizeMB = (image.length / (1024 * 1024)).toFixed(2);
    const content = `${getEmoji(button.client, 'success')} ${lockerText(lang, 'done', {
      count: result.count ?? 0, time: Number(result.timeSec ?? 0).toFixed(1),
    })}`;

    let deliveredViaR2 = false;
    try {
      await show('success', content, `attachment://${fileName}`, new AttachmentBuilder(image, { name: fileName }));
    } catch (discordError: unknown) {
      if (!isDiscordPayloadTooLargeError(discordError)) throw discordError;
      log.commands.warn({ sizeMB, r2: isR2TempUploadConfigured() }, 'Discord rejected locker attachment, trying R2');
      if (!isR2TempUploadConfigured()) {
        await fail('tooLarge');
        return;
      }
      let imageUrl: string;
      try {
        imageUrl = await uploadTempImageToR2(image, fileName, {
          prefix: 'locker',
          contentType: fileName.endsWith('.jpg') ? 'image/jpeg' : 'image/webp',
        });
      } catch (uploadError: unknown) {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
        log.commands.error({ error: message }, 'Error uploading locker image to R2');
        await fail('tooLarge');
        return;
      }
      await show('success', `${content} · [${fileName}](${imageUrl})`, imageUrl);
      deliveredViaR2 = true;
    }

    log.commands.info(
      { filename: fileName, count: result.count, sizeMB, deliveredViaR2, time: result.timeSec, filters },
      'Locker generated successfully',
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    log.commands.error({ error: message, stack, items: itemCount }, 'Error processing locker');
    await fail('failed').catch(() => undefined);
  }
}

async function handleMostUsed(
  button: ButtonInteraction,
  view: LockerPanelView,
  account: EpicAccount,
): Promise<void> {
  await button.deferUpdate();
  const { lang } = view;
  const text = (key: string, vars?: Record<string, string>) => translate(`locker.mostUsed.${key}`, lang, vars);
  const show = async (content: string, style: EmbedStyle, image?: Buffer) => button.editReply(
    await buildLockerPanel(view, {
      content, style, ...(image ? {
        imageUrl: `attachment://${MOST_USED_FILE_NAME}`,
        file: new AttachmentBuilder(image, { name: MOST_USED_FILE_NAME }),
      } : {}),
    }),
  );

  try {
    const date = (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(lang, { ...options, timeZone: 'UTC' }).format(value);
    const image = await generateMostUsedForAccount({
      accountId: account.accountId,
      accessToken: account.accessToken,
      displayName: view.displayName,
      lang,
      texts: (favourite) => {
        const lastUsed = new Date(favourite.lastUsed);
        return {
          title: text(favourite.type === 'outfit' ? 'title' : 'button'),
          uses: text('uses'),
          lastUsed: Number.isNaN(lastUsed.getTime()) ? '' : text('lastUsed', { date: date(lastUsed, { dateStyle: 'medium' }) }),
          worn: text('worn'),
          unworn: text('unworn'),
          since: text('since', { date: date(USAGE_SINCE, { month: 'long', year: 'numeric' }) }),
        };
      },
    });
    if (!image) {
      await show(`❌ ${text('empty')}`, 'error');
      return;
    }
    await show(`${getEmoji(button.client, 'success')} **${text('button')}**`, 'success', image);
  } catch (error: unknown) {
    log.commands.error(
      { error: error instanceof Error ? error.message : String(error), accountId: account.accountId },
      'Locker most used failed',
    );
    await show(`❌ ${text('error')}`, 'error').catch(() => undefined);
  }
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName("locker")
    .setDescription('View your Fortnite locker cosmetics with filters')
    .setNameLocalizations(buildDiscordLocalizations('locker.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('locker.cmd.description'))
    .setDMPermission(true)
    .addStringOption(lockerFormatOption),

  auth: true,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    try {
      // Verificar usuario y cuentas
      const user = await UsuarioInfo.findOne({ id: interaction.user.id });
      if (!user || !user.deviceAuths || user.deviceAuths.length === 0) {
        const embed = await generarEmbedError("noCuenta", { client: interaction.client, interaction });
        await interaction.editReply({ embeds: [embed] });
        return;
      }

      const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
      if (!mainAccount) {
        const embed = await generarEmbedError("noMain", { client: interaction.client, interaction });
        await interaction.editReply({ embeds: [embed] });
        return;
      }

      // Obtener avatar
      const authorData = await getMainAccountAuthor(interaction.user.id);
      const lang = (await getUserLanguage(interaction.user.id, interaction.locale)) as SupportedLanguage;
      const view: LockerPanelView = {
        lang,
        userId: interaction.user.id,
        displayName: resolveDisplayName(mainAccount, authorData ?? null),
        author: authorData ?? null,
        overview: await fetchAthenaProfile(mainAccount.accountId, mainAccount.accessToken)
          .then((profile) => summarizeLocker(profile, lang))
          .catch((error: unknown) => {
            log.commands.warn({ error: error instanceof Error ? error.message : String(error) }, 'Locker counts unavailable');
            return null;
          }),
        filters: { types: ['all'], rarities: ['all'], chapters: ['all'], exclusive: false },
      };
      const { filters } = view;
      const panel = () => buildLockerPanel(view);

      const reply = await interaction.editReply(await panel());
      const collector = reply.createMessageComponentCollector({ time: 300000 });

      collector.on("collect", async (component) => {
        try {
          if (component.user.id !== interaction.user.id) {
            await component.reply({ content: translate('epic.errors.onlyAuthor', lang), ephemeral: true });
            return;
          }

          if (component.isStringSelectMenu()) {
            const key = ({ locker_type: 'types', locker_filter: 'rarities', locker_chapter: 'chapters' } as const)[component.customId];
            if (!key) return;
            filters[key] = mergeSelection(filters[key], component.values);
            await component.update(await panel());
          } else if (component.isButton()) {
            if (component.customId === 'locker_exclusive') {
              filters.exclusive = !filters.exclusive;
              await component.update(await panel());
            } else if (component.customId === 'locker_most_used') {
              await handleMostUsed(component, view, mainAccount);
            } else if (component.customId === 'locker_generate') {
              await handleGenerate(component, view, mainAccount, readLockerFormat(interaction));
            }
          }
        } catch (error: unknown) {
          log.commands.error({ error: error instanceof Error ? error.message : String(error) }, 'Locker panel interaction failed');
        }
      });

      collector.on("end", () => log.commands.debug("Locker collector ended"));
    } catch (error: any) {
      log.commands.error({ error: error.message, stack: error.stack }, "Error in locker command");

      const errorMsg = await translateForUser(
        interaction.user.id,
        'epic.errors.unexpected',
        undefined,
        interaction.locale,
      );
      const embed = await createEmbed({ style: 'error', description: errorMsg, interaction });

      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({ embeds: [embed], components: [] });
        } else {
          await interaction.reply({ embeds: [embed], ephemeral: true });
        }
      } catch (replyError: any) {
        log.commands.error({ error: replyError.message }, "Error sending reply");
      }
    }
  },
};

export default command;
