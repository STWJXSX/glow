/**
 * Info Subcommand Handler
 */

import axios from 'axios';
import type { Client } from 'discord.js';
import { ChatInputCommandInteraction } from 'discord.js';
import { log } from '#helpers/core/logger.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import {
  fetchAccountAgeGate,
  fetchEpicWallet,
  fetchFortnitePrivacy,
  fetchKwsParentalSettings,
  fetchLauncherAccountSecurity,
  type KwsParentalSetting,
} from '#helpers/epic/account/accountRestrictions.ts';
import { getLauncherToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { endpoints } from '#helpers/core/endpoints.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { accountSection, replyWithAccountEmbed } from './accountEmbedHelper.ts';

function joinDot(parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(' · ');
}

function labeled(label: string, value: string): string {
  return `**${label}:** ${value}`;
}

function boolChip(client: Client, label: string, positive: boolean): string {
  return `${getEmoji(client, positive ? 'success' : 'error')} ${label}`;
}

function textOrEmpty(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

function discordTs(dateStr: string | undefined | null, unknownDate: string, style: 'd' | 'R' | 'F' = 'd'): string {
  if (!dateStr) return unknownDate;
  try {
    const ts = Math.floor(new Date(dateStr).getTime() / 1000);
    if (Number.isNaN(ts)) return dateStr;
    return `<t:${ts}:${style}>`;
  } catch {
    return dateStr;
  }
}

const KWS_LABEL_KEY_MAP: Record<string, string> = {
  'chat.text': 'text',
  'chat.voice': 'voice',
  'party.party-joinability': 'partyJoinability',
  'chat.enhanced-text-reporting': 'enhancedTextReporting',
  'chat.enhanced-voice-reporting': 'enhancedVoiceReporting',
  'chat.filter-out-mature-language': 'filterMatureLanguage',
  'chat.filter-out-pii': 'filterPii',
  'profile.require-pin-to-add-friend': 'requirePinToAddFriend',
  'communications.curtain-tower': 'curtainTower',
};

const KWS_VALUE_KEY_MAP: Record<string, string> = {
  everybody: 'everybody',
  friends: 'friends',
  nobody: 'nobody',
  Private: 'private',
  Public: 'public',
  FriendsOnly: 'friendsOnly',
  'prefer-not-recording': 'preferNotRecording',
  'always-on': 'alwaysOn',
};

const KWS_DISPLAY_ORDER = Object.keys(KWS_LABEL_KEY_MAP);

function formatKwsValue(
  setting: KwsParentalSetting,
  labels: Record<string, string>,
  yesText: string,
  noText: string,
): string {
  const val = setting.effectiveValue;
  let formatted: string;
  if (typeof val === 'boolean') {
    formatted = val ? yesText : noText;
  } else if (typeof val === 'string') {
    const valueKey = KWS_VALUE_KEY_MAP[val];
    formatted = valueKey && labels[valueKey] ? labels[valueKey] : `\`${val}\``;
  } else if (val === null || val === undefined) {
    formatted = '—';
  } else {
    formatted = `\`${String(val)}\``;
  }

  const tags: string[] = [];
  if (
    setting.effectiveSource &&
    setting.effectiveSource !== 'default' &&
    setting.effectiveSource !== 'preference'
  ) {
    tags.push(setting.effectiveSource);
  }
  if (setting.denyReason) {
    tags.push(`⚠️ ${setting.denyReason}`);
  }

  return tags.length > 0 ? `${formatted} (${tags.join(', ')})` : formatted;
}

export async function handleInfoSubcommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;
  const client = interaction.client;

  try {
    const user = await UsuarioInfo.findOne({ id: userId });
    if (!user) throw new Error('User not found');

    const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
    if (!mainAccount) throw new Error('Main account not found');

    const authorData = await getMainAccountAuthor(userId, {
      accountId: mainAccount.accountId,
      accessToken: mainAccount.accessToken,
      displayName: mainAccount.displayName,
    });

    let accountData: Record<string, unknown>;
    try {
      const res = await axios.get(`${endpoints.ACCOUNT_PUBLIC}/${mainAccount.accountId}`, {
        headers: {
          Authorization: `bearer ${mainAccount.accessToken}`,
          'Content-Type': 'application/json',
        },
      });
      accountData = res.data;
    } catch (err: unknown) {
      log.epic.error({ err }, 'Error getting account info');
      const errorMsg = await translateForUser(userId, 'account.info.errors.fetchFailed');
      const embed = await createGenericErrorEmbed({ message: errorMsg }, interaction);
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const accountId = String(accountData.id ?? mainAccount.accountId);

    // Fetch only the new fields not already returned by ACCOUNT_PUBLIC
    const [launcherToken, ageGateRequired, fnPrivacy] = await Promise.all([
      getLauncherToken(mainAccount.accessToken),
      fetchAccountAgeGate(mainAccount.accessToken),
      fetchFortnitePrivacy(mainAccount.accessToken, accountId),
    ]);
    const [launcherSecurity, kwsSettings, wallet] = launcherToken
      ? await Promise.all([
          fetchLauncherAccountSecurity(launcherToken),
          fetchKwsParentalSettings(accountId, launcherToken),
          fetchEpicWallet(launcherToken),
        ])
      : [null, null, null];

    const unknownDate = await translateForUser(userId, 'account.info.values.unknownDate');
    const yesText = await translateForUser(userId, 'account.info.values.yes');
    const noText = await translateForUser(userId, 'account.info.values.no');
    const noneText = await translateForUser(userId, 'account.info.values.none');

    const chips = {
      twoFa: await translateForUser(userId, 'account.info.compact.twoFa'),
      adult: await translateForUser(userId, 'account.info.compact.adult'),
      email: await translateForUser(userId, 'account.info.compact.email'),
      rename: await translateForUser(userId, 'account.info.compact.rename'),
    };

    const l = {
      accountId: await translateForUser(userId, 'account.info.fields.accountId'),
      email: await translateForUser(userId, 'account.info.fields.email'),
      country: await translateForUser(userId, 'account.info.fields.country'),
      preferredLanguage: await translateForUser(userId, 'account.info.fields.preferredLanguage'),
      name: await translateForUser(userId, 'account.info.fields.name'),
      lastName: await translateForUser(userId, 'account.info.fields.lastName'),
      phoneNumber: await translateForUser(userId, 'account.info.fields.phoneNumber'),
      company: await translateForUser(userId, 'account.info.fields.company'),
      failedLoginAttempts: await translateForUser(userId, 'account.info.fields.failedLoginAttempts'),
      lastReviewedSecuritySettings: await translateForUser(userId, 'account.info.fields.lastReviewedSecuritySettings'),
      lastLogin: await translateForUser(userId, 'account.info.fields.lastLogin'),
      numberOfDisplayNameChanges: await translateForUser(userId, 'account.info.fields.numberOfDisplayNameChanges'),
      lastDisplayNameChange: await translateForUser(userId, 'account.info.fields.lastDisplayNameChange'),
      cabinedMode: await translateForUser(userId, 'account.info.fields.cabinedMode'),
      ageGateRequired: await translateForUser(userId, 'account.info.fields.ageGateRequired'),
      publicLeaderboardsOptOut: await translateForUser(userId, 'account.info.fields.publicLeaderboardsOptOut'),
      externalAuths: await translateForUser(userId, 'account.info.fields.externalAuths'),
    };

    const email = textOrEmpty(accountData.email);
    const country = textOrEmpty(accountData.country);
    const language = textOrEmpty(accountData.preferredLanguage);
    const firstName = textOrEmpty(accountData.name);
    const lastName = textOrEmpty(accountData.lastName);
    const phone = textOrEmpty(accountData.phoneNumber);
    const company = textOrEmpty(accountData.company);

    const profileLines = [
      labeled(l.accountId, `\`${accountId}\``),
      email ? labeled(l.email, `\`${email}\``) : null,
      country ? labeled(l.country, country) : null,
      language ? labeled(l.preferredLanguage, language) : null,
      firstName ? labeled(l.name, firstName) : null,
      lastName ? labeled(l.lastName, lastName) : null,
      phone ? labeled(l.phoneNumber, phone) : null,
      company ? labeled(l.company, company) : null,
    ].filter(Boolean) as string[];

    const emailVerified = accountData.emailVerified === true;
    const tfaEnabled = accountData.tfaEnabled === true;
    const isAdult = accountData.minorVerified !== true;
    const canRename = accountData.canUpdateDisplayName === true;
    const failedLogins = Number(accountData.failedLoginAttempts ?? 0);
    const renameCount = Number(accountData.numberOfDisplayNameChanges ?? 0);

    const badgesLine = joinDot([
      boolChip(client, chips.email, emailVerified),
      boolChip(client, chips.twoFa, tfaEnabled),
      boolChip(client, chips.adult, isAdult),
    ]);

    const statusLines = [
      badgesLine,
      launcherSecurity?.cabinedMode !== null && launcherSecurity?.cabinedMode !== undefined
        ? labeled(l.cabinedMode, launcherSecurity.cabinedMode ? yesText : noText)
        : null,
      ageGateRequired !== null
        ? labeled(l.ageGateRequired, ageGateRequired ? yesText : noText)
        : null,
      fnPrivacy?.optOutOfPublicLeaderboards !== null && fnPrivacy?.optOutOfPublicLeaderboards !== undefined
        ? labeled(l.publicLeaderboardsOptOut, fnPrivacy.optOutOfPublicLeaderboards ? yesText : noText)
        : null,
      launcherSecurity
        ? labeled(
            l.externalAuths,
            launcherSecurity.externalAuths.length > 0
              ? launcherSecurity.externalAuths.map((t) => t.toUpperCase()).join(', ')
              : noneText,
          )
        : null,
      labeled(l.failedLoginAttempts, String(failedLogins)),
      labeled(
        l.lastReviewedSecuritySettings,
        discordTs(accountData.lastReviewedSecuritySettings as string, unknownDate, 'd'),
      ),
      labeled(l.lastLogin, discordTs(accountData.lastLogin as string, unknownDate, 'R')),
      joinDot([
        labeled(l.numberOfDisplayNameChanges, String(renameCount)),
        boolChip(client, chips.rename, canRename),
      ]),
      labeled(
        l.lastDisplayNameChange,
        discordTs(accountData.lastDisplayNameChange as string, unknownDate, 'd'),
      ),
    ].filter(Boolean) as string[];

    const sectionStatus = await translateForUser(userId, 'account.info.sections.status');
    const blocks = [
      profileLines.join('\n'),
      '',
      accountSection(sectionStatus),
      statusLines.map((line) => `> ${line}`).join('\n'),
    ];

    if (wallet) {
      const sectionWallet = await translateForUser(userId, 'account.info.sections.wallet');
      const walletLines = [
        wallet.walletBalance
          ? labeled(await translateForUser(userId, 'account.info.wallet.balance'), `\`${wallet.walletBalance}\``)
          : null,
        wallet.epicRewardsBalance
          ? labeled(await translateForUser(userId, 'account.info.wallet.rewards'), `\`${wallet.epicRewardsBalance}\``)
          : null,
        wallet.couponsCount !== null
          ? labeled(await translateForUser(userId, 'account.info.wallet.coupons'), String(wallet.couponsCount))
          : null,
      ].filter(Boolean) as string[];
      if (walletLines.length > 0) {
        blocks.push('', accountSection(sectionWallet), walletLines.map((line) => `> ${line}`).join('\n'));
      }
    }

    if (kwsSettings && kwsSettings.length > 0) {
      const sectionParental = await translateForUser(userId, 'account.info.sections.parental');
      const parentalValueLabels: Record<string, string> = {};
      for (const valueKey of new Set(Object.values(KWS_VALUE_KEY_MAP))) {
        parentalValueLabels[valueKey] = await translateForUser(
          userId,
          `account.info.parental.values.${valueKey}`,
        );
      }

      const sortedSettings = [...kwsSettings].sort((a, b) => {
        const keyA = `${a.namespace}.${a.settingName}`;
        const keyB = `${b.namespace}.${b.settingName}`;
        const idxA = KWS_DISPLAY_ORDER.indexOf(keyA);
        const idxB = KWS_DISPLAY_ORDER.indexOf(keyB);
        return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
      });

      const parentalLines: string[] = [];
      for (const setting of sortedSettings) {
        const fullKey = `${setting.namespace}.${setting.settingName}`;
        const labelKey = KWS_LABEL_KEY_MAP[fullKey];
        const label = labelKey
          ? await translateForUser(userId, `account.info.parental.${labelKey}`)
          : fullKey;
        parentalLines.push(labeled(label, formatKwsValue(setting, parentalValueLabels, yesText, noText)));
      }

      blocks.push('', accountSection(sectionParental), parentalLines.map((line) => `> ${line}`).join('\n'));
    }

    await replyWithAccountEmbed(interaction, userId, {
      style: 'info',
      title: await translateForUser(userId, 'account.info.title'),
      description: blocks.join('\n'),
      footerKey: 'brand',
      author: authorData,
      timestamp: false,
    });

    log.epic.info({ userId, displayName: mainAccount.displayName }, 'Account info retrieved');
  } catch (error: unknown) {
    log.epic.error({ error }, 'Error handling info subcommand');
    const embed = await createGenericErrorEmbed(error, interaction);
    await interaction.editReply({ embeds: [embed] });
  }
}
