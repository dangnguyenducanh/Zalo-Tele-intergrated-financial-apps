// Response shapes of the REST API (docs/04 §4.4). Features add their own types here.

export type Language = 'vi' | 'en';
export type ThemeMode = 'light' | 'dark' | 'system';
export type Reminder = 'off' | 'daily' | 'weekly';

export type User = {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
  status: 'active' | 'locked';
  language: Language;
  theme: ThemeMode;
  defaultWalletId: string | null;
  notify: Reminder; // the evening reminder choice (docs/05 §5.10.4)
  assistantOn: boolean; // the "Trợ lý" switch, on by default (docs/05 §5.10.4)
  assistantModel?: AssistantModel; // the model that answers (T89, docs/05 §5.10.12): qwen unless chosen; an older server sends none
  haikuConsentAt?: string | null; // when the user first chose Auto or Haiku after the dialog (set once); null until then
};
export type AssistantModel = 'qwen' | 'auto' | 'haiku';

// A proactive message the Dashboard banner shows (GET /notices/latest, docs/04 §4.4 Notices): the text is written by the server in the user's language.
export type Notice = { id: string; kind: string; text: string; createdAt: string };

// POST /auth/register, /auth/login and /auth/refresh all answer with this.
export type AuthResponse = { accessToken: string; user: User };

export type RegisterInput = { name: string; email: string; password: string; language: Language };

// POST /auth/register answers 202 instead of 201 when a code was emailed (docs/04 §4.4). No session yet:
// `email` is the masked address, `signupToken` goes back with the code (decision D1).
export type SignupPending = { email: string; resendAfter: number; signupToken: string };

// POST /auth/register/verify answers like register today (an AuthResponse); resend answers 202 with this.
export type VerifySignupInput = { email: string; code: string; signupToken: string };
export type ResendAnswer = { resendAfter: number };

// POST /auth/password/forgot { email } answers 202 with a ResendAnswer; POST /auth/password/reset answers 204 (no session).
export type ResetPasswordInput = { email: string; code: string; newPassword: string };

export type UpdateMeInput = Partial<Pick<User, 'name' | 'language' | 'theme' | 'defaultWalletId' | 'notify' | 'assistantOn' | 'assistantModel'>>;

// POST /chat-links/claim/preview: the chat a claim token ("tap to link" in a chat) would link.
export type ClaimPreview = { platform: 'telegram' | 'zalo' | 'whatsapp'; displayName: string };

// Every API error has this shape (docs/04 §4.5).
export type ApiError = { error: { code: string; message: string; details?: unknown } };

export function isApiError(value: unknown): value is ApiError {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value as { error: unknown };
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';
}
