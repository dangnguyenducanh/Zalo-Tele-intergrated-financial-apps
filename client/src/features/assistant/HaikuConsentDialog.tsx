import { useTranslation } from 'react-i18next';
import ConfirmDialog from '@/components/ConfirmDialog';

// The first switch away from Qwen (docs/05 §5.10.12): the user is told, in their language, what goes to Anthropic before the choice is saved. Thôi / Cancel closes it and keeps Qwen; Đồng ý / Agree
// lets the picker save. Focus starts on the safe button, Esc cancels, and focus returns to the picker (ConfirmDialog is a MUI Dialog).
export default function HaikuConsentDialog({ open, onAgree, onCancel }: { open: boolean; onAgree: () => void; onCancel: () => void }) {
  const { t } = useTranslation('assistant');
  return <ConfirmDialog open={open} title={t('consent.title')} message={t('consent.message')} confirmLabel={t('consent.agree')} cancelLabel={t('consent.cancel')} onConfirm={onAgree} onCancel={onCancel} />;
}
