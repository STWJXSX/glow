import { MessageFlags } from 'discord.js';
import type { BotEvent } from '#structures/types.ts';
import { checkBlacklist } from '#helpers/core/client/blacklistGate.ts';
import { getUserLanguage } from '#helpers/locales/index.ts';
import { log } from '#helpers/core/logger.ts';
import { buildEpicEmbed, getEpicAuthor } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { dealTranslator, SHARE_PREFIX } from '#helpers/commands/br/discounts.ts';
import { openDealPanel } from '#helpers/commands/br/dealPanel.ts';
import { loadDealShop, scanDeals, shareKey } from '#helpers/epic/br/checkout/dealShop.ts';
import { refreshMainAccountTokenForUser } from '#helpers/epic/auth/tokenRefresh.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

const recent = new Set<string>();

// Public cards outlive the private collector, including across restarts and rotations.
const event: BotEvent<'interactionCreate'> = {
  name: 'interactionCreate',
  async execute(_client, button) {
    if (!button.isButton() || !button.customId.startsWith(SHARE_PREFIX)) return;
    const id = button.user.id;
    await button.deferReply({ flags: MessageFlags.Ephemeral });
    const lang = await getUserLanguage(id, button.locale);
    const t = dealTranslator(lang);
    const explain = async (description: string) => {
      const embed = await buildEpicEmbed(id, { style: 'warning', description }, button, lang);
      await button.editReply({ embeds: [embed] });
    };
    if (recent.has(id)) return explain(t('wait'));
    recent.add(id);
    setTimeout(() => recent.delete(id), 5000).unref();
    try {
      if (!(await checkBlacklist(button)).allowed) return explain(t('denied'));
      const user = await UsuarioInfo.findOne({ id });
      if (!user?.aceptarTOS || !user.deviceAuths.some(d => d.cuentaMain)) {
        return explain(t('linkAccount'));
      }
      const shop = await loadDealShop(lang);
      const key = button.customId.slice(SHARE_PREFIX.length);
      const offer = shop.rows.find(r => shareKey(r.id) === key);
      if (!offer) return explain(t('offerGone'));
      const { mainAccount } = await refreshMainAccountTokenForUser(user, id);
      if (!mainAccount) return explain(t('session'));
      const scan = await scanDeals(shop, mainAccount, {}, offer.id);
      if (scan.complete) return explain(t('complete'));
      if (!scan.deals.length) return explain(t('offerUnverified'));
      const author = await getEpicAuthor(id, mainAccount);
      await openDealPanel(button, shop, [{ ...scan, accountId: mainAccount.accountId, author, detail: true }]);
    } catch {
      log.commands.warn('[discounts] Shared price unavailable');
      await explain(t('priceFailed'));
    }
  },
};
export default event;
