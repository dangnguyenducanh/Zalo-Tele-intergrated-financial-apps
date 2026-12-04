import { Navigate, type RouteObject } from 'react-router';

// Categories live in Cài đặt now (features/settings/CategoriesSection.tsx): old links and bookmarks land on that section.
export const categoriesRoutes: RouteObject[] = [{ path: '/categories', element: <Navigate to="/settings#categories" replace /> }];
