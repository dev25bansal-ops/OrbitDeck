/**
 * G3 — the "Load a recording" control's SIZING and FAILURE contract.
 *
 * Two behaviours were added when the importer was hardened, neither of which a
 * parser test can see:
 *
 *  1. SIZE GUARD. `await file.text()` materialises the whole file as a string
 *     and the parser then allocates a number array per channel column; a huge
 *     CSV is hundreds of MB of live objects and, before this guard, an OOM
 *     mid-parse surfaced as an uncaught RangeError rather than a message. A
 *     file over `MAX_RECORDING_BYTES` must be refused BEFORE `text()` is called
 *     and must report the limit honestly.
 *
 *  2. GUARDED PARSE. A parse that throws (allocation failure, or any defect)
 *     must be caught and listed, not take the console down. `parseTelemetryCsv`
 *     is mocked here so the throw is deterministic.
 *
 * RED WITHOUT THE FIX: the size case called `file.text()` on the oversized
 * file (allocation) and loaded/errored unpredictably; the parse case let the
 * exception escape the async handler as an unhandled rejection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Controllable parse implementation so the throw path is deterministic.
const h = vi.hoisted(() => ({
  parseImpl: ((..._args: unknown[]) => ({ ok: false as const, errors: [{ line: 0, message: 'unmocked parse' }] })) as (...args: unknown[]) => unknown,
  realParse: undefined as unknown as (...args: unknown[]) => unknown,
}));

vi.mock('../../src/data/telemetryRecording', async (importActual) => {
  const actual = await importActual<typeof import('../../src/data/telemetryRecording')>();
  // Capture the REAL parser once; the component's import resolves to the wrapper.
  h.realParse = actual.parseTelemetryCsv as unknown as (...args: unknown[]) => unknown;
  return {
    ...actual,
    parseTelemetryCsv: (...args: Parameters<typeof actual.parseTelemetryCsv>) => h.parseImpl(...(args as unknown[])) as ReturnType<typeof actual.parseTelemetryCsv>,
  };
});

import { RecordingImportButton, MAX_RECORDING_BYTES } from '../../src/components/replay/RecordingImportButton';
import { hasRecording, clearRecording } from '../../src/state/recordingStore';

/** A File-like object with a controllable size/text(), enough for the handler. */
function fakeFile(size: number, text: () => Promise<string>): File {
  return { size, text } as unknown as File;
}

function chooseFile(file: File): void {
  const input = screen.getByLabelText(/Choose a telemetry CSV to replay/i) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  clearRecording();
  // Default the parse mock back to the REAL parser.
  h.parseImpl = h.realParse;
});

afterEach(() => {
  cleanup();
  clearRecording();
});

describe('RecordingImportButton — size guard', () => {
  it('refuses a file over the cap WITHOUT reading it, and names the limit', async () => {
    const text = vi.fn().mockResolvedValue('time,eps-bus-v\n0,28\n');
    render(<RecordingImportButton />);
    chooseFile(fakeFile(MAX_RECORDING_BYTES + 1, text));

    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    // The whole point: we never allocated the document.
    expect(text).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/over the 25 MB limit/);
    expect(hasRecording()).toBe(false);
  });

  it('accepts a file at the cap (the boundary is inclusive)', async () => {
    const csv = 'time,eps-bus-v\n0,28.1\n1,28.0\n';
    const text = vi.fn().mockResolvedValue(csv);
    render(<RecordingImportButton />);
    chooseFile(fakeFile(MAX_RECORDING_BYTES, text));

    await waitFor(() => expect(text).toHaveBeenCalled());
    expect(hasRecording()).toBe(true);
  });
});

describe('RecordingImportButton — guarded parse', () => {
  it('reports a parse that throws instead of letting the exception escape', async () => {
    h.parseImpl = () => {
      throw new Error('allocation failed');
    };
    const text = vi.fn().mockResolvedValue('time,eps-bus-v\n0,28\n');
    render(<RecordingImportButton />);
    chooseFile(fakeFile(1024, text));

    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    expect(screen.getByRole('alert').textContent).toMatch(/could not parse the file: allocation failed/);
    expect(hasRecording()).toBe(false);
  });
});
