import { Box } from '@mui/material';
import telegram from '@/assets/brands/telegram.svg';
import whatsapp from '@/assets/brands/whatsapp.svg';
import zalo from '@/assets/brands/zalo.svg';

export type ChatApp = 'telegram' | 'zalo' | 'whatsapp';

// The real marks of the chat apps (SVG Logos and Simple Icons, CC0), in their own colours. Zalo's mark is a
// wordmark, so it is drawn wider. Decorative: the text next to it always names the app.
const SRC: Record<ChatApp, { src: string; ratio: number }> = {
  telegram: { src: telegram, ratio: 1 },
  whatsapp: { src: whatsapp, ratio: 1 },
  zalo: { src: zalo, ratio: 2.63 },
};

export default function ChatLogo({ app, size = 16 }: { app: ChatApp; size?: number }) {
  const { src, ratio } = SRC[app];
  const height = ratio > 1 ? Math.round(size * 0.75) : size;
  return <Box component="img" src={src} alt="" aria-hidden width={Math.round(height * ratio)} height={height} sx={{ display: 'block', flexShrink: 0 }} />;
}
