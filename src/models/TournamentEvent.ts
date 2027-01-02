import { Schema, model } from 'mongoose';

/** Tournaments seen while Epic listed them. Afterwards they can only be asked for by id. */
export interface ITournamentEvent {
  /** Event id without the `epicgames_` prefix and the region suffix. */
  name: string;
  displayId: string;
}

const tournamentEventSchema = new Schema<ITournamentEvent>({
  name: { type: String, required: true, unique: true },
  displayId: { type: String, default: '' },
}, { timestamps: true });

export default model<ITournamentEvent>('TournamentEvent', tournamentEventSchema);
