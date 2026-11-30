import mongoose from 'mongoose';

// docs/03 §3.7 `appSettings`: one document, { _id: 'global', assistantEnabled }, the admin's runtime switch for the local model.
// No document = the value of ASSISTANT_ENABLED. The agent service never reads it: Express sends the gate's result with every turn.
const appSettingSchema = new mongoose.Schema(
  {
    _id: { type: String },
    assistantEnabled: { type: Boolean },
  },
  { collection: 'appSettings', versionKey: false },
);

export const AppSetting = mongoose.model('AppSetting', appSettingSchema);
