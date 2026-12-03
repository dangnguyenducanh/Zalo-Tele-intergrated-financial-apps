import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// The largest single money value (10 nghìn tỷ ₫) for an amount, an opening balance or a budget limit.
// Totals are summed as doubles, which are exact only up to 2^53 ≈ 9 × 10^15: about 900 values this large still add up exactly.
export const MAX_MONEY = 10_000_000_000_000;

// Text typed on some phones arrives as a base letter plus a combining accent. Notes and merchants are saved in NFC (one composed character), so the
// same word is the same string for search, grouping (recurring bills) and comparison (docs/03 §3.3).
const nfc = (value) => (typeof value === 'string' ? value.normalize('NFC') : value);

// Where a bot draft came from: used to edit the bot's reply and to ignore a webhook delivered twice.
const chatRefSchema = new mongoose.Schema(
  {
    platform: { type: String, enum: ['telegram', 'zalo', 'whatsapp'], required: true },
    chatId: { type: String, required: true },
    messageId: { type: String, required: true },
  },
  { _id: false },
);

// What the reader (the agent, Claude Haiku 5.5, docs/04 §4.8) read from a receipt photo. Only receipt drafts have it.
const receiptSchema = new mongoose.Schema(
  {
    merchant: { type: String, set: nfc },
    address: String,
    date: String, // as printed on the receipt, e.g. "20/11/2026"
    total: Number,
    items: [{ _id: false, name: String, quantity: Number, unitPrice: Number, amount: Number }],
    reconciled: Boolean, // the line items add up to the total
    kieMs: Number, // how long the reader took, in ms (the agent's `ms`; the name is from when KIE read receipts)
    fileRef: String, // the chat platform's file reference; the image itself is not stored
  },
  { _id: false },
);

// docs/03 §3.3 `transactions`. Amounts are whole VND; "delete" only sets deletedAt.
const transactionSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: 'User', required: true },
    walletId: { type: ObjectId, ref: 'Wallet', required: true },
    categoryId: { type: ObjectId, ref: 'Category', required: true },
    type: { type: String, enum: ['expense', 'income'], required: true },
    amount: { type: Number, required: true, validate: (v) => Number.isSafeInteger(v) && v > 0 && v <= MAX_MONEY },
    note: { type: String, set: nfc, trim: true, maxlength: 200, default: '' },
    occurredAt: { type: Date, required: true },
    status: { type: String, enum: ['draft', 'confirmed'], default: 'confirmed' }, // bots create drafts
    source: { type: String, enum: ['web', 'telegram', 'zalo', 'whatsapp', 'receipt'], default: 'web' },
    chatRef: { type: chatRefSchema, default: undefined },
    // Only a recurring-bill draft the cron made (B3): true until its text was sent to the chat, so "ok", a correction or a category name
    // cannot reach a draft the user has not seen (bot/core.js pendingDraft). Absent on every other row, and never part of the API.
    undelivered: { type: Boolean, default: undefined },
    receipt: { type: receiptSchema, default: undefined },
    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform: (doc, ret) => {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.undelivered;
        return ret;
      },
    },
  },
);

transactionSchema.index({ userId: 1, status: 1, occurredAt: -1 }); // lists, dashboard
transactionSchema.index({ userId: 1, categoryId: 1, occurredAt: -1 }); // budgets, stats by category
transactionSchema.index({ userId: 1, walletId: 1 }); // wallet balance
// A webhook delivered twice cannot create a second draft. chatId is part of the key because Telegram
// numbers messages per chat, so two users' chats both have a message 7.
transactionSchema.index(
  { 'chatRef.platform': 1, 'chatRef.chatId': 1, 'chatRef.messageId': 1 },
  { unique: true, partialFilterExpression: { chatRef: { $exists: true } } },
);

export const Transaction = mongoose.model('Transaction', transactionSchema);
