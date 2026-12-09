import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import {
  applyPhaseState, applyState, type InternalMatrixDocument, type MatrixState, type Status,
} from '@/lib/quant-matrix';

/**
 * The Quant Matrix is internal. Its content is not in the app: it is downloaded from the
 * private `internal-docs` bucket, where storage policies allow reads only for the admin
 * (public.sec_is_admin()) and writes only to the status-override object. Anyone else gets
 * an error from the server and `denied` is true — the browser never receives the content.
 */
const BUCKET = 'internal-docs';
const MATRIX_PATH = 'quant-matrix/matrix.json';
const STATE_PATH = 'quant-matrix/state.json';
const EMPTY_STATE: MatrixState = { items: {}, phases: {} };
const QUERY_KEY = ['quant-matrix-internal'];

async function readJson<T>(path: string): Promise<T> {
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error) throw error;
  return JSON.parse(await data.text()) as T;
}

export function useQuantMatrix() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const key = [...QUERY_KEY, user?.id ?? null];

  const query = useQuery({
    queryKey: key,
    enabled: !!user,
    retry: false,
    queryFn: async () => {
      const [doc, state] = await Promise.all([
        readJson<InternalMatrixDocument>(MATRIX_PATH),
        readJson<MatrixState>(STATE_PATH),
      ]);
      return { doc, state: { ...EMPTY_STATE, ...state } };
    },
  });

  const doc = query.data?.doc;
  const state = query.data?.state ?? EMPTY_STATE;

  const update = useMutation({
    mutationFn: async (next: MatrixState) => {
      const body = new Blob([JSON.stringify(next)], { type: 'application/json' });
      const { error } = await supabase.storage.from(BUCKET)
        .update(STATE_PATH, body, { contentType: 'application/json', cacheControl: '0' });
      if (error) throw error;
      return next;
    },
    onSuccess: (next) => queryClient.setQueryData(key, (old: typeof query.data) => (old ? { ...old, state: next } : old)),
  });

  const items = useMemo(() => (doc ? applyState(state, doc.items) : []), [doc, state]);
  const phases = useMemo(() => (doc ? applyPhaseState(state, doc.roadmap) : []), [doc, state]);

  const setItemStatus = (id: string, status: Status) =>
    update.mutateAsync({ ...state, items: { ...state.items, [id]: { ...state.items?.[id], status } } });
  const setPhaseStatus = (phase: number, status: Status) =>
    update.mutateAsync({ ...state, phases: { ...state.phases, [phase]: status } });

  return {
    items, phases, currentPriority: doc?.currentPriority ?? [],
    isLoading: !!user && query.isLoading,
    /** Signed in, but the server refused the internal documents (not the admin account). */
    denied: !!user && query.isError,
    saving: update.isPending, setItemStatus, setPhaseStatus,
  };
}
