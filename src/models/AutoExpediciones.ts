import { Schema, model, Document } from 'mongoose';

export const EXPEDITION_STRATEGIES = ['seguras', 'cantidad'] as const;
export type ExpeditionStrategy = typeof EXPEDITION_STRATEGIES[number];

export function isSuccessMinimum(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

export function expeditionPreferences(entry?: {minSuccessPct?: number; strategy?: ExpeditionStrategy} | null) {
  // Entries created before per-account settings have no minimum. New activations start at 100%.
  return { minSuccessPct: entry?.minSuccessPct ?? (entry ? 0 : 100), strategy: entry?.strategy ?? 'seguras' };
}

interface IAccountExpedition {
  minSuccessPct?: number;
  strategy?: ExpeditionStrategy;
  isActive: boolean;
  rewardTypes: string[];
  createdAt: Date;
  lastActivity: Date;
  lastExpeditionNotice?: string;
  displayName: string;
}

export interface IAutoExpediciones extends Document {
  discordId: string;
  accounts: Map<string, IAccountExpedition>;
  updatedAt: Date;
}

const autoExpedicionesSchema = new Schema<IAutoExpediciones>({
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
      minSuccessPct: { type: Number, min: 0, max: 100, validate: isSuccessMinimum },
      strategy: { type: String, enum: EXPEDITION_STRATEGIES },
      rewardTypes: {
        type: [String],
        default: [],
      },
      createdAt: {
        type: Date,
        default: Date.now,
      },
      lastExpeditionNotice: String,
      lastActivity: {
        type: Date,
        default: Date.now,
      },
      displayName: {
        type: String,
        default: '',
      },
    },
    default: new Map(),
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

// Middleware para actualizar updatedAt
autoExpedicionesSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

export default model<IAutoExpediciones>('AutoExpediciones', autoExpedicionesSchema, 'autoexpediciones');
