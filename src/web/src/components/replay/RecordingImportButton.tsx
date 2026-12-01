/**
 * G3 — "Load a recording": the import control for a team's own telemetry.
 *
 * WHAT A TEAM DOES. Click, pick a CSV, and the console's strips switch from the
 * simulator's values to the recording's. The parse is strict (see
 * data/telemetryRecording.ts): a malformed file produces a readable error list
 * and NOTHING is loaded, rather than a half-loaded console drawing a confident
 * line through data that does not exist.
 *
 * WHY THE ERRORS ARE RENDERED IN FULL. A 500-row export with six bad lines
 * should show all six. Reporting the first and stopping makes the fix a
 * whack-a-mole loop, and this is a surface a builder meets on their first day.
 *
 * THE HONEST LABEL. An imported recording is history, not a rehearsal. The
 * banner says so and names the row count, because a loaded file changes what
 * every strip means and a reader must be able to tell at a glance that the
 * numbers are no longer the simulator's.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Upload, X, AlertTriangle } from 'lucide-react';
import { parseTelemetryCsv, type RecordingParseError } from '../../data/telemetryRecording';
import { loadRecording, clearRecording, getRecording } from '../../state/recordingStore';

/**
 * Refuse files larger than this BEFORE reading them into a string.
 *
 * WHY A CAP AT ALL. `await file.text()` materialises the ENTIRE file as a JS
 * string and `parseTelemetryCsv` then splits it and allocates a number array
 * per channel column. A 25 MB CSV is already ~5 million characters; parsed into
 * per-sample arrays across 13 channels it is hundreds of MB of live objects —
 * enough to OOM a 32-bit-ish tab or blank the console on a phone. Worse, the
 * failure used to be an uncaught RangeError mid-parse, so the operator saw a
 * dead page instead of a message. 25 MB comfortably covers a long recording
 * (a 1 Hz history of a week is well under it) while staying far from the size
 * that turns the parse into an OOM.
 */
export const MAX_RECORDING_BYTES = 25 * 1024 * 1024;

export interface RecordingImportButtonProps {
  /** Called after a recording loads or clears, so the console can repaint. */
  onRecordingChange?: () => void;
}

export const RecordingImportButton: React.FC<RecordingImportButtonProps> = ({ onRecordingChange }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<RecordingParseError[]>([]);
  const [loaded, setLoaded] = useState<{ channels: number; samples: number } | null>(() => {
    const rec = getRecording();
    return rec ? { channels: rec.channels.length, samples: rec.timesSec.length } : null;
  });

  const handleFile = useCallback(async (file: File) => {
    setErrors([]);
    // Size guard FIRST — before `file.text()` allocates the whole document.
    if (file.size > MAX_RECORDING_BYTES) {
      const mb = (file.size / (1024 * 1024)).toFixed(1);
      setErrors([{
        line: 0,
        message: `file is ${mb} MB, over the ${MAX_RECORDING_BYTES / (1024 * 1024)} MB limit — split it or downsample the recording`,
      }]);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      // FileReader/text() can reject for a file the browser lost access to.
      setErrors([{ line: 0, message: `could not read the file: ${err instanceof Error ? err.message : String(err)}` }]);
      return;
    }
    // The parse is wrapped: a malformed-but-huge file, or one that trips an
    // allocation failure, must surface as a listed problem, not an uncaught
    // throw that takes the whole console down.
    let result: ReturnType<typeof parseTelemetryCsv>;
    try {
      result = parseTelemetryCsv(text);
    } catch (err) {
      setErrors([{ line: 0, message: `could not parse the file: ${err instanceof Error ? err.message : String(err)}` }]);
      return;
    }
    if (!result.ok) {
      // Nothing is loaded on a failed parse — the previous recording, if any,
      // stays active. A half-switched console is the state to avoid.
      setErrors(result.errors);
      return;
    }
    loadRecording(result.recording);
    setLoaded({ channels: result.recording.channels.length, samples: result.recording.timesSec.length });
    onRecordingChange?.();
  }, [onRecordingChange]);

  const clear = useCallback(() => {
    clearRecording();
    setLoaded(null);
    setErrors([]);
    onRecordingChange?.();
  }, [onRecordingChange]);

  return (
    <div className="flex flex-col items-end space-y-1">
      <div className="flex items-center space-x-1.5">
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          aria-label="Choose a telemetry CSV to replay"
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Reset so re-picking the SAME file fires change again.
            e.target.value = '';
            if (f) void handleFile(f);
          }}
        />
        {loaded ? (
          <button
            onClick={clear}
            className="px-3 py-1 bg-mcc-info/15 hover:bg-mcc-info/25 text-mcc-info border border-mcc-info/50 flex items-center space-x-1.5 transition font-bold shadow-sm"
            title="Stop replaying the imported recording and return to the simulator"
          >
            <X className="w-3.5 h-3.5" />
            <span>Recording: {loaded.samples} samples / {loaded.channels} ch</span>
          </button>
        ) : (
          <button
            onClick={() => inputRef.current?.click()}
            className="px-3 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text border border-mcc-line flex items-center space-x-1.5 transition font-bold shadow-sm"
            title="Load a recorded telemetry CSV and drive the strips from it (G3)"
          >
            <Upload className="w-3.5 h-3.5 text-mcc-info" />
            <span>Load recording</span>
          </button>
        )}
      </div>

      {loaded && (
        <span className="text-[9px] text-mcc-caution font-mono">
          Imported history — not simulator output
        </span>
      )}

      {errors.length > 0 && (
        <div
          role="alert"
          className="max-w-md bg-mcc-void border border-mcc-caution/60 px-2 py-1.5 text-[10px] text-mcc-caution space-y-0.5"
        >
          <div className="font-bold flex items-center space-x-1">
            <AlertTriangle className="w-3 h-3" />
            <span>Recording not loaded — {errors.length} problem{errors.length === 1 ? '' : 's'}</span>
          </div>
          {errors.slice(0, 6).map((e, i) => (
            <div key={i} className="font-mono">
              {e.line > 0 ? `line ${e.line}: ` : ''}{e.message}
            </div>
          ))}
          {errors.length > 6 && <div>…and {errors.length - 6} more</div>}
        </div>
      )}
    </div>
  );
};
