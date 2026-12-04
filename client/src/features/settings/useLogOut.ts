import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/useAuth';

// The same logout as the account menu: end the session, then /logged-out with the e-mail to sign back in with.
// Replace, so Back cannot return to this account's pages; no saved "from" page or filters for the next person (BUG-013).
export function useLogOut() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return async () => {
    const email = user?.email;
    await logout();
    await navigate('/logged-out', { replace: true, state: { email } });
  };
}
