import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { api } from './api';
import uiReducer from './uiSlice';

// A factory so every test can start from a fresh store; the app uses the single `store` below.
export function makeStore() {
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer, ui: uiReducer },
    middleware: (getDefault) => getDefault().concat(api.middleware),
  });
  setupListeners(store.dispatch); // lets a query that asks for `refetchOnFocus` hear that the tab came back to the front
  return store;
}

export const store = makeStore();

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
