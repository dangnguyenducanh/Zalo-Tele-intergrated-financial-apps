import { Alert, Box, TextField, type AlertProps, type TextFieldProps } from '@mui/material';
import { useId, type ReactNode } from 'react';
import { CircleAlert } from '@/components/icons';

// The label above a sign-in field (600 14px), shared with the code boxes.
export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <Box component="label" htmlFor={htmlFor} sx={{ display: 'block', fontWeight: 600, fontSize: '0.875rem', color: 'text.primary', mb: '7px' }}>
      {children}
    </Box>
  );
}

// A sign-in field: label above, a 50px white box. `action` is drawn at the right end of the label row (Login's
// "Forgot password?") but comes after the box in the DOM, so Tab goes box → action → submit.
export default function AuthField({ label, action, margin: _margin, sx, ...props }: TextFieldProps & { action?: ReactNode }) {
  const id = useId();
  return (
    <Box sx={{ position: 'relative', mt: '22px' }}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <TextField
        {...props}
        id={id}
        fullWidth
        sx={[{ '& .MuiOutlinedInput-input': { py: '13.5px', px: '14px', fontSize: '1rem' }, '& .MuiFormHelperText-root': { mx: 0, mt: '6px' } },...(Array.isArray(sx) ? sx : [sx])]}
      />
      {action && <Box sx={{ position: 'absolute', top: 0, right: 0, fontSize: '0.875rem', lineHeight: 1.5 }}>{action}</Box>}
    </Box>
  );
}

// The error (or success) line above a form: tinted, with an icon, its first sentence in bold ("Email or password is
// wrong." then the detail). The text is the translated API message as it is.
export function AuthAlert({ children, severity = 'error', ...props }: Omit<AlertProps, 'children' | 'severity'> & { children: string; severity?: 'error' | 'success' }) {
  const [, first = children, rest = ''] = /^(.+?[.!?])(\s.*)?$/s.exec(children) ?? [];
  return (
    <Alert
      {...props}
      severity={severity}
      icon={severity === 'error' ? <CircleAlert size={18} strokeWidth={1.75} aria-hidden /> : undefined}
      sx={(theme) => ({
        mt: '22px',
        py: 0.5,
        px: '14px',
        fontSize: '0.90625rem',
        color: theme.palette[severity].main,
        bgcolor: `color-mix(in srgb, ${theme.palette[severity].main} 7%, ${theme.palette.background.paper})`,
        '& .MuiAlert-icon': { color: 'inherit', mr: 1.25 },
      })}
    >
      <Box component="b" sx={{ fontWeight: 600 }}>
        {first}
      </Box>
      {rest}
    </Alert>
  );
}
