import { useState } from 'react';
import { errorCodeOf } from '@/features/admin/adminApi';
import { useUploadReceiptMutation } from './botApi';
import { resizeImage } from './resizeImage';

// Upload a receipt photo (F10), started from the camera button in the composer on "Hôm nay": shrink it in the
// browser (≤ 1600 px JPEG), POST /api/receipts, and the server reads it (20–40 s) and stores a draft, which then
// appears under "Chờ bạn xác nhận". One photo at a time.
// status and error are a key and an error code, not finished text: they are translated when shown, so they follow a
// language switch (BUG-031).
export function useReceiptUpload() {
  const [uploadReceipt] = useUploadReceiptMutation();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'reading' | 'done' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    setStatus('reading');
    const image = await resizeImage(file).catch(() => null); // null: the browser cannot open it as an image
    const failure = image
      ? await uploadReceipt(image)
          .unwrap()
          .then(() => null, errorCodeOf) // reader errors arrive as codes: RECEIPT_UNREADABLE, KIE_TIMEOUT, …
      : 'UNSUPPORTED_MEDIA_TYPE';
    setBusy(false);
    setStatus(failure ? null : 'done');
    setError(failure);
  }

  return { busy, status, error, upload };
}
