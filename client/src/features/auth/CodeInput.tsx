import { Box, FormHelperText } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useId, type ClipboardEvent, type ReactNode, type Ref } from 'react';
import { FONT_MONO, MARK } from '@/theme/theme';
import { FieldLabel } from './AuthField';

export const CODE_LENGTH = 6;

const digitsOnly = (text: string) => text.replace(/\D/g, '').slice(0, CODE_LENGTH);

type Props = {
  name?: string;
  label: ReactNode;
  error?: boolean;
  helperText?: ReactNode;
  autoFocus?: boolean;
  disabled?: boolean;
  value: string;
  onChange: (value: string) => void;
  // Called with the code once its 6th digit is typed or pasted. Leave it out (or pass autoSubmit={false}) for a
  // screen that has more to fill in before it submits, such as the new password on /forgot-password.
  onComplete?: (code: string) => void;
  autoSubmit?: boolean;
  inputRef?: Ref<HTMLInputElement>;
};

// The 6-digit emailed code (docs/05 §5.11.2): six 52px boxes on screen, but one real input laid over them, so
// paste, autofill and screen readers see one field. The box the next digit goes into gets the focus ring.
export default function CodeInput({ name, label, error = false, helperText, autoFocus, disabled, value, onChange, onComplete, autoSubmit = true, inputRef }: Props) {
  const id = useId();
  const helperId = `${id}-helper`;

  function change(next: string) {
    onChange(next);
    if (autoSubmit && next.length === CODE_LENGTH && next !== value) onComplete?.(next);
  }

  // maxLength would cut a pasted "123 456" to "123 45" before onChange sees it, so paste is cleaned here first.
  function paste(event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    const next = digitsOnly(event.clipboardData.getData('text'));
    if (next) change(next);
  }

  const current = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <Box sx={{ mt: '22px' }}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Box
        sx={(theme) => ({
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: `repeat(${CODE_LENGTH}, minmax(0, 52px))`,
          maxWidth: 352, // six boxes and their gaps: the invisible input covers no more than them
          gap: { xs: '6px', sm: '8px' },
          '&:focus-within [data-current]': {
            borderColor: theme.palette.ink,
            borderWidth: 1.5,
            boxShadow: `0 0 0 3px ${alpha(MARK, 0.75)}`,
          },
        })}
      >
        {Array.from({ length: CODE_LENGTH }, (_, i) => (
          <Box
            key={i}
            aria-hidden
            data-current={i === current ? '' : undefined}
            sx={(theme) => ({
              height: 52,
              display: 'grid',
              placeItems: 'center',
              border: `1px solid ${error ? theme.palette.error.main : theme.palette.rule2}`,
              borderRadius: '6px',
              bgcolor: 'background.paper',
              color: 'text.primary',
              fontFamily: FONT_MONO,
              fontWeight: 500,
              fontSize: 22,
              opacity: disabled ? 0.5 : 1,
            })}
          >
            {value[i] ?? ''}
          </Box>
        ))}
        <Box
          component="input"
          id={id}
          name={name}
          value={value}
          onChange={(event) => change(digitsOnly(event.target.value))}
          onPaste={paste}
          ref={inputRef}
          autoFocus={autoFocus}
          disabled={disabled}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={CODE_LENGTH}
          pattern={`\\d{${CODE_LENGTH}}`}
          aria-invalid={error}
          aria-describedby={helperText ? helperId : undefined}
          // Invisible but there: it takes the taps, the keys and the paste; the boxes under it show the digits.
          sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', m: 0, p: 0, border: 0, opacity: 0, fontSize: 16, cursor: 'text' }}
        />
      </Box>
      {helperText && (
        <FormHelperText id={helperId} error={error} sx={{ mx: 0, mt: '6px' }}>
          {helperText}
        </FormHelperText>
      )}
    </Box>
  );
}
