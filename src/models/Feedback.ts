import { Schema, model, Document } from 'mongoose';

export type FeedbackType = 'suggestion' | 'bugreport';
const statuses = [
  'pending',
  'accepted',
  'investigating',
  'found',
  'planned',
  'progress',
  'testing',
  'release',
  'resolved',
  'rejected',
  'duplicate',
] as const;
export type FeedbackStatus = (typeof statuses)[number];

export interface IFeedback extends Document {
  ref: string;
  controlId: string;
  priority: string;
  votes: string[];
  followers: string[];
  visible: boolean;
  infoRequested?: boolean;
  note: string;
  workaround: string;
  attachmentIds: string[];
  shareImages: boolean;
  imagesDone: boolean;
  nextSync: Date;
  attempts: number;
  failure: string;
  revision: number;
  origin: string;
  closedAt: Date;
  held: boolean;
  /** Discord message ID in the feedback channel */
  messageId: string;
  /** Channel where the feedback was posted */
  channelId: string;
  /** User who submitted */
  userId: string;
  /** Type of feedback */
  type: FeedbackType;
  /** Original title */
  title: string;
  /** Original description */
  description: string;
  /** Optional image URL */
  imageUrl: string | null;
  /** Original language */
  originalLang: string;
  /** Title translated to English (if original was not English) */
  titleEn: string;
  /** Description translated to English (if original was not English) */
  descriptionEn: string;
  /** Current status */
  status: FeedbackStatus;
  /** Trello card id (if Trello is configured) */
  trelloCardId: string | null;
  /** Trello card URL (for the DM link) */
  trelloCardUrl: string | null;
  /** Timestamp */
  createdAt: Date;
}

const feedbackSchema = new Schema<IFeedback>({
  ref: { type: String, unique: true, sparse: true },
  controlId: String,
  priority: { type: String, default: 'Medium' },
  votes: [String],
  followers: [String],
  visible: Boolean,
  infoRequested: Boolean,
  note: String,
  workaround: String,
  attachmentIds: [String],
  shareImages: Boolean,
  imagesDone: Boolean,
  nextSync: { type: Date, index: true },
  attempts: { type: Number, default: 0 },
  failure: String,
  revision: { type: Number, default: 0 },
  origin: String,
  closedAt: Date,
  held: Boolean,
  messageId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  userId: { type: String, required: true },
  type: { type: String, enum: ['suggestion', 'bugreport'], required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  imageUrl: { type: String, default: null },
  originalLang: { type: String, default: 'en' },
  titleEn: { type: String, default: '' },
  descriptionEn: { type: String, default: '' },
  status: { type: String, enum: statuses, default: 'pending' },
  trelloCardId: { type: String, default: null },
  trelloCardUrl: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
});

export default model<IFeedback>('Feedback', feedbackSchema);
