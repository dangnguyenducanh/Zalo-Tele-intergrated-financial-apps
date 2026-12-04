import { Navigate, type RouteObject } from 'react-router';

// The budgets live on the Tháng page now (features/month); old links and bookmarks land there.
export const budgetsRoutes: RouteObject[] = [{ path: '/budgets', element: <Navigate to="/month" replace /> }];
