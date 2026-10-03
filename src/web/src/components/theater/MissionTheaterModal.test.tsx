/**
 * W53 client contract: Mission Theater must not treat a signed journal as
 * trustworthy after only checking its self-consistent hash chain.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionTheaterModal } from './MissionTheaterModal';

const mocks = vi.hoisted(() => ({
  verifyJournalChain: vi.fn(),
  verifySignedJournal: vi.fn(),
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => 'room-w53',
  getRoomScopedApiToken: async () => 'seat-token',
}));

vi.mock('@shared/missionJournal', () => ({
  verifyJournalChain: mocks.verifyJournalChain,
  verifySignedJournal: mocks.verifySignedJournal,
}));

const journal = {
  roomId: 'room-w53',
  scenarioId: 'SCN-ADCS-01',
  spacecraftId: 'pixxel-firefly-01',
  startedAt: 1_000,
  lastActivityAt: 1_000,
  events: [],
  mirrors: [],
  chainHead: 'head',
  chainHeadSig: 'signature',
  chainHeadSigAlgorithm: 'RS256',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.verifyJournalChain.mockReset();
  mocks.verifySignedJournal.mockReset();
});

describe('MissionTheater signed journal verification', () => {
  it('rejects a signed journal whose head signature is invalid', async () => {
    mocks.verifyJournalChain.mockResolvedValue({ ok: true });
    mocks.verifySignedJournal.mockResolvedValue({ ok: false, reason: 'bad-signature' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/.well-known/jwks.json')) {
        // WAVE-1: the fixture must carry the SAME fields the gateway's JWKS
        // publishes and `fetchJournalPublicKey` filters on (alg === 'RS256'
        // && use === 'sig'). Without them the key resolves to null and the
        // modal correctly takes the "signature not checked" branch — so this
        // test was exercising the wrong path entirely.
        return new Response(
          JSON.stringify({
            keys: [{ kty: 'RSA', n: 'modulus', e: 'AQAB', alg: 'RS256', use: 'sig' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify(journal), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(<MissionTheaterModal onClose={() => {}} initialRoomId="room-w53" />);
    fireEvent.click(screen.getByText('LOAD JOURNAL'));

    await waitFor(() => {
      expect(mocks.verifySignedJournal).toHaveBeenCalledWith(journal, expect.any(String));
    });
    expect(screen.getByRole('alert').textContent).toContain('FAILED');
    expect(screen.getByText(/signature/i)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });
});
