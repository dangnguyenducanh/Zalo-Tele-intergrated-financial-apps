import { createContext } from 'react';

// Where the top bar shows the page title (AppLayout sets it once the bar is on screen; PageTitle draws the h1 into it).
export const TitleSlot = createContext<HTMLElement | null>(null);
