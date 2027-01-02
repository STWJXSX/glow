import { Schema, model, Document } from 'mongoose';

export interface IAccountAutoFreeGames {
  isActive: boolean;
  createdAt: Date;
  lastActivity: Date;
  accountId: string;
  /** Store country of the account, so a run can tell that nothing is left to do without logging in. */
  country?: string;
  /** Current giveaways already settled for the account (owned, claimed or notified). */
  handledOffers?: string[];
  /** Orders Epic accepted that were not in the library yet when checked. */
  pendingOffers?: string[];
}

export interface IAutoFreeGames extends Document {
  discordId: string;
  accounts: Map<string, IAccountAutoFreeGames>;
  updatedAt: Date;
}

const autoFreeGamesSchema = new Schema<IAutoFreeGames>({
  discordId: { type: String, required: true, unique: true },
  accounts: {
    type: Map,
    of: {
      isActive: { type: Boolean, default: false },
      createdAt: { type: Date, default: Date.now },
      lastActivity: { type: Date, default: Date.now },
      accountId: { type: String, required: true },
      country: String,
      handledOffers: { type: [String], default: undefined },
      pendingOffers: { type: [String], default: undefined },
    },
    default: new Map(),
  },
  updatedAt: { type: Date, default: Date.now },
});

autoFreeGamesSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

const AutoFreeGames = model<IAutoFreeGames>('AutoFreeGames', autoFreeGamesSchema);
export default AutoFreeGames;

export async function setAutoFreeGames(discordId: string, accountId: string, isActive: boolean): Promise<void> {
  const accountPath = `accounts.${accountId}`;
  if (!isActive) {
    await AutoFreeGames.updateOne({ discordId, [accountPath]: { $exists: true } }, { $set: { [`${accountPath}.isActive`]: false } });
    return;
  }
  await AutoFreeGames.updateOne({ discordId }, {
    $set: { [`${accountPath}.isActive`]: true, [`${accountPath}.accountId`]: accountId },
  }, { upsert: true, setDefaultsOnInsert: false });
}
