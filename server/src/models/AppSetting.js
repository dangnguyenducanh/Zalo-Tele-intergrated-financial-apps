import mongoose from 'mongoose';

// docs/03 §3.7 `appSettings`: one document, { _id: 'global', assistantEnabled }, the admin's runtime switch for the assistant's model (Claude Haiku 5.5). `haikuEnabled` (T89) is gone (docs/02 §2.15.3):
// a stored value is ignored. No document = the value of ASSISTANT_ENABLED. The agent service never reads it: Express sends the gate's result with every turn.
const appSettingSchema = new mongoose.Schema(
  {
    _id: { type: String },
    assistantEnabled: { type: Boolean },
  },
  { collection: 'appSettings', versionKey: false },
);

export const AppSetting = mongoose.model('AppSetting', appSettingSchema);
