import { Schema, model, type Document } from 'mongoose';

export type AppEmojiPool = 'core' | 'fixed' | 'dynamic';

export interface IAppEmoji extends Document {
  key: string;
  discordId: string;
  discordName: string;
  animated: boolean;
  pool: AppEmojiPool;
  assetHash: string;
  lastUsedAt: Date;
  createdAt: Date;
}

const appEmojiSchema = new Schema<IAppEmoji>({
  key: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  discordId: {
    type: String,
    required: true,
    index: true,
  },
  discordName: {
    type: String,
    required: true,
    index: true,
  },
  animated: {
    type: Boolean,
    default: false,
  },
  pool: {
    type: String,
    enum: ['core', 'fixed', 'dynamic'],
    required: true,
    index: true,
  },
  assetHash: {
    type: String,
    required: true,
  },
  lastUsedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

appEmojiSchema.index({ pool: 1, lastUsedAt: 1 });

const AppEmoji = model<IAppEmoji>('AppEmoji', appEmojiSchema);
export default AppEmoji;
