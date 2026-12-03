import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/useAuth';

// Logs out and leaves for a plain /login, without the `from` that ProtectedRoute saved on the way out: the next person to log in on this
// browser starts at /, not on this user's last page and filters (BUG-013). Used by the account menu and the phone's "Thêm" sheet.
export function useLogOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  return async () => {
    await logout();
    await navigate('/login', { replace: true });
  };
}
