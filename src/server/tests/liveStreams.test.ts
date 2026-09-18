import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStreamPolling } from '../src/streams/liveStreams.js';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('external stream polling configuration', () => {
  it('DISABLE_STREAMS=1 prevents initial requests and periodic polling', () => {
    vi.useFakeTimers();
    vi.stubEnv('DISABLE_STREAMS', '1');
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    startStreamPolling();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
