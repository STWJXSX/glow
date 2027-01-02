import { Schema, model, Document } from 'mongoose';

export interface IAccountAutoWinterfest {
  isActive: boolean;
  createdAt: Date;
  lastActivity: Date;
  accountId: string;
  priority?: string[];
  lastClaimAt?: Date;
  lastCampfireAt?: Date;
}

export interface IAutoWinterfest extends Document {
  discordId: string;
  accounts: Map<string, IAccountAutoWinterfest>;
  updatedAt: Date;
}

const autoWinterfestSchema = new Schema<IAutoWinterfest>({
  discordId: {
    type: String,
    required: true,
    unique: true,
  },
  accounts: {
    type: Map,
    of: {
      isActive: {
        type: Boolean,
        default: false,
      },
      createdAt: {
        type: Date,
        default: Date.now,
      },
      lastActivity: {
        type: Date,
        default: Date.now,
      },
      lastClaimAt: Date,
      lastCampfireAt: Date,
      priority: { type: [String], default: undefined },
      accountId: {
        type: String,
        required: true,
      },
    },
    default: new Map(),
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

autoWinterfestSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

const AutoWinterfest = model<IAutoWinterfest>('AutoWinterfest', autoWinterfestSchema);
export default AutoWinterfest;

export async function setAutoWinterfest(discordId: string, accountId: string, isActive: boolean): Promise<void> {
  const accountPath = `accounts.${accountId}`;
  if (!isActive) {
    await AutoWinterfest.updateOne({ discordId, [accountPath]: { $exists: true } }, { $set: { [`${accountPath}.isActive`]: false } });
    return;
  }
  await AutoWinterfest.updateOne({ discordId }, {
    $set: { [`${accountPath}.isActive`]: true, [`${accountPath}.accountId`]: accountId },
  }, { upsert: true, setDefaultsOnInsert: false });
}
