import { Schema, model } from 'mongoose';
import { AUTOMATION_ACCOUNT_SUSPENSION_SCHEMA, type AutomationAccountSuspension } from '#helpers/epic/automation/accountSuspensionSchema.ts';
import type { SeenPrice } from '#helpers/epic/br/checkout/deals.ts';

export interface DealSubscription extends AutomationAccountSuspension {
  accountId: string;
  isActive: boolean;
  limit: number;
  cosmeticType?: string;
  seen: SeenPrice[];
  checkedAt: Date;
}

const account = new Schema<DealSubscription>({
  accountId: { type: String, required: true },
  isActive: { type: Boolean, default: true },
  limit: { type: Number, required: true, min: 0 },
  cosmeticType: String,
  seen: [{ _id: false, id: String, price: Number }],
  checkedAt: { type: Date, required: true },
  ...AUTOMATION_ACCOUNT_SUSPENSION_SCHEMA,
}, { _id: false });

const schema = new Schema<{ discordId: string; accounts: Map<string, DealSubscription> }>({
  discordId: { type: String, required: true, unique: true },
  accounts: { type: Map, of: account, default: () => new Map() },
});

export default model('ChollosAlert', schema);
