import { Schema, model } from 'mongoose';
import { AUTOMATION_ACCOUNT_SUSPENSION_SCHEMA } from '#helpers/epic/automation/accountSuspensionSchema.ts';

export const BACKPACK_RARITIES = ['c', 'uc', 'r', 'vr', 'sr'] as const;
export type BackpackRarity = typeof BACKPACK_RARITIES[number];
export const BACKPACK_CATEGORIES = ['weapons', 'traps'] as const;
export type BackpackCategory = typeof BACKPACK_CATEGORIES[number];

export interface BackpackSettings {
  accountId: string;
  isActive: boolean;
  /** Recycles for real. Accounts turned on while this was a simulation stay in it until they are turned on again. */
  live?: boolean;
  suspended?: boolean;
  suspendedAt?: Date | null;
  weapons: BackpackRarity[];
  traps: BackpackRarity[];
  onlyNewTemplates: boolean;
  protectedTemplates: string[];
  maxUnits: number;
  reserveUnits: number;
  version: string;
  lastPreview?: { session: string; units: number; at: Date };
  lastRun?: { units: number; status: 'done' | 'stopped' | 'unexpected'; at: Date };
}

const accountSchema = new Schema<BackpackSettings>({
  ...AUTOMATION_ACCOUNT_SUSPENSION_SCHEMA,
  accountId: { type: String, required: true },
  isActive: { type: Boolean, default: false },
  live: { type: Boolean, default: false },
  weapons: { type: [String], enum: BACKPACK_RARITIES, default: [] },
  traps: { type: [String], enum: BACKPACK_RARITIES, default: [] },
  onlyNewTemplates: { type: Boolean, default: true },
  protectedTemplates: { type: [String], default: [] },
  maxUnits: { type: Number, min: 1, max: 1000, default: 100 },
  reserveUnits: { type: Number, min: 0, max: 1000, default: 0 },
  version: { type: String, required: true },
  lastPreview: {
    type: new Schema({ session: String, units: Number, at: Date }, { _id: false }),
    default: undefined,
  },
  lastRun: {
    type: new Schema({ units: Number, status: String, at: Date }, { _id: false }),
    default: undefined,
  },
}, { _id: false });

export default model('RecycleBackpack', new Schema({
  discordId: { type: String, required: true, unique: true },
  accounts: { type: Map, of: accountSchema, default: new Map() },
}));
