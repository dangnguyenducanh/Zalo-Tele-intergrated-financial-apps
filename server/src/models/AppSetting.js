import mongoose from 'mongoose';

// docs/03 §3.7 `appSettings`: one document, { _id: 'global', assistantEnabled, haikuEnabled }, the admin's runtime switches for the local model and for Haiku 5.5.
// No document = the value of ASSISTANT_ENABLED. The agent service never reads it: Express sends the gate's result with every turn.
const appSettingSchema = new mongoose.Schema(
  {
    _id: { type: String },
    assistantEnabled: { type: Boolean },
    haikuEnabled: { type: Boolean }, // the admin's switch "Cho phép Haiku 5.5" (docs/02 §2.14.2): a missing document or field reads as false
  },
  { collection: 'appSettings', versionKey: false },
);

export const AppSetting = mongoose.model('AppSetting', appSettingSchema);
