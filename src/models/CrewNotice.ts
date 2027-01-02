import { Schema, model, Document } from 'mongoose';

/** Accounts that want a DM about their Fortnite Crew. Deleted when the subscription is over. */
export interface ICrewNotice extends Document {
  discordId: string;
  accountId: string;
  /** Next monthly rewards still to announce. */
  rewardsAt?: Date | null;
  /** End date that was already announced. */
  warnedEnd?: Date;
  checkedAt?: Date;
}

const crewNoticeSchema = new Schema<ICrewNotice>({
  discordId: { type: String, required: true },
  accountId: { type: String, required: true },
  rewardsAt: Date,
  warnedEnd: Date,
  checkedAt: Date,
});
crewNoticeSchema.index({ discordId: 1, accountId: 1 }, { unique: true });

const CrewNotice = model<ICrewNotice>('CrewNotice', crewNoticeSchema);
export default CrewNotice;

export async function setCrewNotice(discordId: string, accountId: string, on: boolean): Promise<void> {
  if (on) await CrewNotice.updateOne({ discordId, accountId }, { $setOnInsert: { discordId, accountId } }, { upsert: true });
  else await CrewNotice.deleteOne({ discordId, accountId });
}
