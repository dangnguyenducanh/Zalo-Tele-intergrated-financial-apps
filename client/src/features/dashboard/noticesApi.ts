import { api } from '@/app/api';
import type { Notice } from '@/types/api';

// The Dashboard banner's two calls (docs/04 §4.4 Notices): the newest unseen proactive message, or null, and "seen".
export const noticesApi = api.injectEndpoints({
  endpoints: (builder) => ({
    getLatestNotice: builder.query<Notice | null, void>({
      query: () => '/notices/latest',
    }),
    // The server marks this notice and every older one seen, so a later visit asks again and gets the next one (or null).
    markNoticeSeen: builder.mutation<void, string>({
      query: (id) => ({ url: `/notices/${id}/seen`, method: 'POST' }),
      async onQueryStarted(_id, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } catch {
          return; // a failed request keeps the banner (the caller shows the error): the cache changes only after the server heard it
        }
        dispatch(noticesApi.util.updateQueryData('getLatestNotice', undefined, () => null));
      },
    }),
  }),
});

export const { useGetLatestNoticeQuery, useMarkNoticeSeenMutation } = noticesApi;
