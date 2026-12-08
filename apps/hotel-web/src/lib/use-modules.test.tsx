import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { useModules } from './use-modules';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useModules', () => {
  it('is not ready and has nothing until the licence answers, then reads its modules', async () => {
    mockFetch({ 'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.housekeeping'], limits: {}, state: 'VALID' } } });
    const { result } = renderHook(() => useModules());
    expect(result.current.ready).toBe(false);
    expect(result.current.has('hotel.housekeeping')).toBe(false);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.has('hotel.housekeeping')).toBe(true);
    expect(result.current.has('hotel.folio')).toBe(false);
  });

  it('when the licence cannot be read it is ready and has no module', async () => {
    mockFetch({ 'GET /api/licence': apiError(500, 'unknown') });
    const { result } = renderHook(() => useModules());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.has('hotel.core')).toBe(false);
  });
});
