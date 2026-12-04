import { Navigate, type RouteObject } from 'react-router';

// The bot inbox moved into "Hôm nay" (drafts, receipt upload) and Settings (linking chats): old links land on "/".
export const botRoutes: RouteObject[] = [{ path: '/bot', element: <Navigate to="/" replace /> }];
