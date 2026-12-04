import { Button, InputAdornment, type TextFieldProps } from '@mui/material';
import Eye from 'lucide-react/icons/eye';
import EyeOff from 'lucide-react/icons/eye-off';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import AuthField from './AuthField';

// A password field with a "Show" / "Hide" text button inside the box. Its accessible name starts with the visible
// word ("Show password"), so a speech-input user can say what they see.
export default function PasswordField(props: TextFieldProps & { action?: ReactNode }) {
  const { t } = useTranslation('auth');
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <AuthField
      {...props}
      type={visible ? 'text' : 'password'}
      slotProps={{
        input: {
          sx: { pr: '6px' },
          endAdornment: (
            <InputAdornment position="end">
              <Button
                size="small"
                variant="text"
                aria-label={t(visible ? 'password.hide' : 'password.show')}
                onClick={() => setVisible(!visible)}
                startIcon={<Icon size={16} strokeWidth={1.75} aria-hidden />}
                sx={{ '& .MuiButton-startIcon': { mr: 0.75 } }}
              >
                {t(visible ? 'password.hideShort' : 'password.showShort')}
              </Button>
            </InputAdornment>
          ),
        },
      }}
    />
  );
}
