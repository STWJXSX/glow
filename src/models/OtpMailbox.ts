import { Schema, model, type Document } from 'mongoose';

/** Per-user OTP email alias owned by a single Discord user. */
export interface IOtpMailbox extends Document {
  discordId: string;
  email: string;
  createdAt: Date;
}

const otpMailboxSchema = new Schema<IOtpMailbox>({
  discordId: { type: String, required: true, index: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  createdAt: { type: Date, default: Date.now },
});

const OtpMailbox = model<IOtpMailbox>('OtpMailbox', otpMailboxSchema);
export default OtpMailbox;
