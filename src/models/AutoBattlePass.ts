import { Schema, model, Document } from 'mongoose';

export const AUTO_PASS_FREQUENCIES = ['daily', 'weekly'] as const;
export type AutoPassFrequency = (typeof AUTO_PASS_FREQUENCIES)[number];

export const AUTO_PASS_KINDS = ['battle', 'lego', 'music'] as const;
export type AutoPassKind = (typeof AUTO_PASS_KINDS)[number];

export interface AutoBattlePassConfig {
  frequency: AutoPassFrequency;
  passes: AutoPassKind[];
}

export interface IAccountAutoBattlePass extends Partial<AutoBattlePassConfig> {
  isActive: boolean;
  createdAt: Date;
  lastActivity: Date;
  accountId: string;
  /** Last complete run, even if there was nothing to claim. The next one is counted from here. */
  lastRunAt?: Date;
  /** Set after an error that will not fix itself in an hour. */
  retryAt?: Date | null;
}

export interface IAutoBattlePass extends Document {
  discordId: string;
  accounts: Map<string, IAccountAutoBattlePass>;
  updatedAt: Date;
}

const autoBattlePassSchema = new Schema<IAutoBattlePass>({
  discordId: { type: String, required: true, unique: true },
  accounts: {
    type: Map,
    of: {
      isActive: { type: Boolean, default: false },
      createdAt: { type: Date, default: Date.now },
      lastActivity: { type: Date, default: Date.now },
      accountId: { type: String, required: true },
      frequency: { type: String, enum: AUTO_PASS_FREQUENCIES },
      passes: { type: [String], default: undefined },
      lastRunAt: Date,
      retryAt: Date,
    },
    default: new Map(),
  },
  updatedAt: { type: Date, default: Date.now },
});

autoBattlePassSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

const AutoBattlePass = model<IAutoBattlePass>('AutoBattlePass', autoBattlePassSchema);
export default AutoBattlePass;

/** Stored settings with the defaults filled in: every pass, once a week. */
export function autoBattlePassConfig(
  entry?: { frequency?: string | null; passes?: readonly string[] | null } | null,
): AutoBattlePassConfig {
  const passes = AUTO_PASS_KINDS.filter((kind) => entry?.passes?.includes(kind));
  return {
    frequency: entry?.frequency === 'daily' ? 'daily' : 'weekly',
    passes: passes.length ? passes : [...AUTO_PASS_KINDS],
  };
}

const DAY_MS = 24 * 60 * 60_000;

export function isAutoBattlePassDue(
  entry: Pick<IAccountAutoBattlePass, 'frequency' | 'lastRunAt' | 'retryAt'>, now = Date.now(),
): boolean {
  if (entry.retryAt && now < entry.retryAt.getTime()) return false;
  if (!entry.lastRunAt) return true;
  const days = autoBattlePassConfig(entry).frequency === 'daily' ? 1 : 7;
  // The job runs every hour: without some margin the time of day would drift.
  return now - entry.lastRunAt.getTime() >= days * DAY_MS - 30 * 60_000;
}

/** Saves settings and/or the switch without touching the rest of the account. */
export async function updateAutoBattlePass(
  discordId: string, accountId: string, patch: Partial<AutoBattlePassConfig> & { isActive?: boolean },
): Promise<void> {
  const path = `accounts.${accountId}`;
  const set = Object.fromEntries(Object.entries(patch).map(([field, value]) => [`${path}.${field}`, value]));
  await AutoBattlePass.updateOne({ discordId }, {
    $set: { ...set, [`${path}.accountId`]: accountId },
  }, { upsert: true, setDefaultsOnInsert: false });
}

export async function setAutoBattlePass(discordId: string, accountId: string, isActive: boolean): Promise<void> {
  if (isActive) return updateAutoBattlePass(discordId, accountId, { isActive });
  const path = `accounts.${accountId}`;
  await AutoBattlePass.updateOne({ discordId, [path]: { $exists: true } }, { $set: { [`${path}.isActive`]: false } });
}
