import type { RouteObject } from 'react-router';

// Tháng: the month's chart, the spending by category and the budgets, on one page (replaces /budgets).
export const monthRoutes: RouteObject[] = [{ path: '/month', lazy: async () => ({ Component: (await import('./MonthPage')).default }) }];
