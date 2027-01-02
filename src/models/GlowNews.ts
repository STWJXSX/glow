import { Schema, model } from 'mongoose';

export const NEWS_TYPES = ['commands', 'announcements', 'launcher', 'giveaways', 'premium', 'weekly'] as const;
export type NewsType = typeof NEWS_TYPES[number];

/** What a server gets when it only picks a channel. Offers and the recap are opt-in. */
export const DEFAULT_NEWS_TYPES: NewsType[] = ['commands', 'announcements', 'launcher', 'giveaways'];

/** Server channel that gets the automatic Glow news. Deleted when an admin turns it off. */
export interface IGlowNews {
  guildId: string;
  channelId: string;
  roleId?: string | null;
  types: NewsType[];
}

const glowNewsSchema = new Schema<IGlowNews>({
  guildId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  roleId: { type: String, default: null },
  types: { type: [String], enum: NEWS_TYPES, default: DEFAULT_NEWS_TYPES },
});

/** Published news: the unique key stops repeats and the weekly recap is built from here. */
export interface IGlowNewsItem {
  key: string;
  type: NewsType;
  data: unknown;
  at: Date;
}

const glowNewsItemSchema = new Schema<IGlowNewsItem>({
  key: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  data: { type: Schema.Types.Mixed, required: true },
  at: { type: Date, required: true, expires: 30 * 24 * 60 * 60 },
});

/** Every command path ever published. Only grows, so a command that comes back is not news. */
export interface IGlowNewsSeen {
  _id: string;
  paths: string[];
}

const glowNewsSeenSchema = new Schema<IGlowNewsSeen>({
  _id: { type: String, required: true },
  paths: { type: [String], default: undefined },
});

export const GlowNewsItem = model<IGlowNewsItem>('GlowNewsItem', glowNewsItemSchema);
export const GlowNewsSeen = model<IGlowNewsSeen>('GlowNewsSeen', glowNewsSeenSchema);
export default model<IGlowNews>('GlowNews', glowNewsSchema);
