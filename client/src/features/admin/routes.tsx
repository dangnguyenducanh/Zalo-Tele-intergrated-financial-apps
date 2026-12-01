import type { RouteObject } from 'react-router';

// Admin pages. router.tsx puts them inside <AdminRoute>, so a non-admin sees the 403 page instead.
export const adminRoutes: RouteObject[] = [
  { path: '/admin/users', lazy: async () => ({ Component: (await import('./AdminUsersPage')).default }) },
  { path: '/admin/categories', lazy: async () => ({ Component: (await import('./AdminCategoriesPage')).default }) },
  { path: '/admin/traces', lazy: async () => ({ Component: (await import('./TracesPage')).default }) },
  { path: '/admin/errors', lazy: async () => ({ Component: (await import('./ErrorsPage')).default }) },
  { path: '/admin/health', lazy: async () => ({ Component: (await import('./HealthPage')).default }) },
  { path: '/admin/prompts', lazy: async () => ({ Component: (await import('./PromptsPage')).default }) },
  { path: '/admin/skills', lazy: async () => ({ Component: (await import('./SkillsPage')).default }) },
];
