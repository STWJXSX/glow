import { Schema, model, Document } from 'mongoose';

/** Accounts that get the new items of every shop while their Pirate Shop is open. Deleted when it closes. */
export interface IPirateShopDaily extends Document {
  discordId: string;
  accountId: string;
  /** End of the open period. */
  until: Date;
  /** UTC day of the last shop that was completed. */
  lastShop?: string;
}

const pirateShopDailySchema = new Schema<IPirateShopDaily>({
  discordId: { type: String, required: true },
  accountId: { type: String, required: true },
  until: { type: Date, required: true },
  lastShop: String,
});
pirateShopDailySchema.index({ discordId: 1, accountId: 1 }, { unique: true });

const PirateShopDaily = model<IPirateShopDaily>('PirateShopDaily', pirateShopDailySchema);
export default PirateShopDaily;

export async function setPirateShopDaily(discordId: string, accountId: string, until: number | null): Promise<void> {
  if (until === null) await PirateShopDaily.deleteOne({ discordId, accountId });
  else await PirateShopDaily.updateOne({ discordId, accountId }, { $set: { until: new Date(until) } }, { upsert: true });
}
