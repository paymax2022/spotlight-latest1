// Paged access to the doctor catalogue, for the screens that list doctors.
//
// Before this, `/services/telemedicine` and `/services/telemedicine/doctors` each
// made ONE unfiltered request. The backend defaults to a 20-row page
// (ginutil.PageParams(c, 20, 0)), so both screens rendered those 20 rows as the
// entire catalogue — an "Available now / N online" count that was a page, not a
// total, and no way to reach anyone further down the list.
//
// Same shape as the paged lists elsewhere in this app (src/features/food/hooks.ts,
// app/film-academy/assignments.tsx): accumulate pages, page by the offset the
// server served, stop when a page comes back short. Every filter stays part of the
// query key, or react-query would serve a cached page belonging to other filters.

import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getDoctorsPage, type DoctorFilters } from '@/api/telemedicine.api';
import { doctorPageSize, nextDoctorOffset } from '@/features/telemedicine/paging';
import type { Doctor } from '@/types/telemedicine';

export function useDoctors(filters: DoctorFilters) {
  const limit = doctorPageSize(filters.limit);
  const { specialtyId, search, minRating, minExperience, availableNow, featured, topRated } = filters;

  // Deliberately unparameterised: v5 takes the page type from `queryFn`'s return
  // (DoctorPage) and the cursor type from `initialPageParam`, which is what keeps
  // `query.data.pages` typed. Naming the page type in the generics instead lands it
  // in the TData slot — `<TQueryFnData, TError, TData, TQueryKey, TPageParam>` —
  // and widens `data` to `{}`, so `.pages` stops existing (tsc caught it).
  const query = useInfiniteQuery({
    queryKey: ['tele-doctors', { specialtyId, search, minRating, minExperience, availableNow, featured, topRated, limit }],
    queryFn:  ({ pageParam }) => getDoctorsPage({ ...filters, limit, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last) => nextDoctorOffset(last),
    staleTime: 30_000,
  });

  // Rows the server may reshuffle between pages (a doctor going offline moves the
  // OFFSET window under a live catalogue), so the accumulation is deduplicated by
  // id rather than trusting two fetches to agree.
  const doctors = useMemo(() => {
    const seen = new Set<string>();
    const out: Doctor[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const doctor of page.items) {
        if (seen.has(doctor.id)) continue;
        seen.add(doctor.id);
        out.push(doctor);
      }
    }
    return out;
  }, [query.data]);

  return { ...query, doctors };
}
