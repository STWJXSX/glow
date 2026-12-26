import { Schema, model } from 'mongoose';

// Discord interaction IDs are unique and can be copied directly from /mod warnings.
const schema = new Schema({
  _id: { type: String, required: true },
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  moderatorId: { type: String, required: true },
  reason: { type: String, required: true, maxlength: 300 },
  createdAt: { type: Date, default: Date.now, required: true },
  revokedAt: { type: Date, default: null },
  revokedBy: String,
  revokeReason: String,
});
schema.index({ guildId: 1, userId: 1, revokedAt: 1, createdAt: -1 });
export default model('ModerationWarning', schema);
