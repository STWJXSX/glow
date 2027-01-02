import { Schema, model } from 'mongoose';
import type { TournamentResult } from '#helpers/epic/br/tournaments/tournamentHistory.ts';

/** Finished tournaments of an account in a region: they never change, so each one is asked for once. */
export interface ITournamentHistory {
  accountId: string;
  region: string;
  /** Finished tournaments already looked up, with or without a result. */
  checked: string[];
  results: TournamentResult[];
}

const tournamentHistorySchema = new Schema<ITournamentHistory>({
  accountId: { type: String, required: true },
  region: { type: String, required: true },
  checked: { type: [String], default: [] },
  results: { type: [Schema.Types.Mixed], default: [] } as any,
}, { timestamps: true });

tournamentHistorySchema.index({ accountId: 1, region: 1 }, { unique: true });

export default model<ITournamentHistory>('TournamentHistory', tournamentHistorySchema);
