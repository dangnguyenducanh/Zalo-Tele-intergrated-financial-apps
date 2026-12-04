import { Box } from '@mui/material';
import { INK, MARK } from '@/theme/theme';

// Copilot's mascot (docs/design/highlighter-ledger, MASCOT): a notebook with an ink cover, pages under it, two eyes, a yellow
// smile and a yellow bookmark ribbon. The same colours in both themes, like the brand mark. Decorative: the button around it is named.
// `blink`: the eyes close for a moment every 6 s, only for people who have not asked for less motion.
export default function Mascot({ size, blink = false }: { size: number | string; blink?: boolean }) {
  return (
    <Box
      component="svg"
      viewBox="0 0 64 64"
      aria-hidden
      sx={{
        width: size,
        height: size,
        flexShrink: 0,
        display: 'block',
        ...(blink && {
          '@keyframes copilot-blink': {
            '0%, 95%, 100%': { transform: 'scaleY(1)' },
            '97%': { transform: 'scaleY(0.1)' },
          },
          '@media (prefers-reduced-motion: no-preference)': {
            '& .eyes': {
              transformOrigin: '32px 30px',
              animation: 'copilot-blink 6s infinite',
            },
          },
        }),
      }}
    >
      <rect x="11" y="42" width="42" height="16" rx="5" fill="#f2f1ea" stroke="#c5cbc6" />
      <path d="M15 50h34M15 53.5h34" stroke="#c5cbc6" />
      <rect x="7" y="8" width="50" height="44" rx="13" fill={INK} stroke="#28503c" strokeWidth="1.5" />
      <path d="M42 3h9v21l-4.5-3.6L42 24z" fill={MARK} />
      <g className="eyes">
        <ellipse cx="24" cy="30" rx="5.6" ry="6.6" fill="#fff" />
        <ellipse cx="39" cy="30" rx="5.6" ry="6.6" fill="#fff" />
        <circle cx="25.6" cy="31.4" r="3" fill={INK} />
        <circle cx="40.6" cy="31.4" r="3" fill={INK} />
        <circle cx="26.7" cy="30" r="1" fill="#fff" />
        <circle cx="41.7" cy="30" r="1" fill="#fff" />
      </g>
      <path d="M27.5 41q4 3.6 8 0" fill="none" stroke={MARK} strokeWidth="2.8" strokeLinecap="round" />
    </Box>
  );
}
