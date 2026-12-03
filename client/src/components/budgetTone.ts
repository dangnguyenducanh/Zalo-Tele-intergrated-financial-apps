import type { Palette } from '@mui/material';
import type { BudgetLevel } from '@/features/budgets/budgetsApi';

// The colour a budget is drawn in at each level (budgetLevel): the accent below 80 %, amber from 80 % up to the limit, red above it.
// Amber here is the bar token (warnBar), not warning.main, which is the amber of text and has to be darker to be read. Every bar and dot
// that shows a level takes its colour from here, so the Budgets page, the dashboard card and BudgetBar cannot drift apart.
export const budgetTone = (palette: Palette, level: BudgetLevel): string => ({ ok: palette.primary.main, warn: palette.warnBar, over: palette.error.main })[level];
