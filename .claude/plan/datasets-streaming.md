# Datasets + Streaming (B+C) — approved plan

## C: datasets-first hardening (no re-download)
- `python tools/fetch_datasets.py --check` → 9/9 ok (OPSSAT-AD md5, Telemanom, ESA extracted dirs).
- `python tools/build_processed.py --check` → current.
- Known gaps recorded in `datasets/processed/telemanom_index.json`: T-10 trains but unevaluated (no label row); B-1 labeled but unmapped; parquet 7 pairs subset only.
- ESA 11.6 GB present; do NOT re-download.

## B: full streaming hub, backend first
Backend (`src/server/src/streams/liveStreams.ts`):
1. SatNOGS TLE poller, no-auth `https://db.satnogs.org/api/tle/?format=json`, 2h cadence, same `classifyStreamError` buckets, freshness window table.
2. Server-side ISS mirror `https://api.wheretheiss.at/v1/satellites/25544`, 15 s cadence + negative cache; single source instead of per-client polling.
3. N2YO keyed source only when `N2YO_API_KEY` set; skipped otherwise (never fail boot).
4. Extend `getStreamHealth()` + `/api/streams/health`; cover in `src/server/tests/streams.test.ts`.
Frontend (`src/web/src/services/liveTelemetryService.ts`):
- Consume via server proxy; preserve per-field staleness gates (no shared counter, no version-counter staleness).

## Gates
Server vitest (streams), web unit (liveTelemetryService), `tsc`, lint. CSP already allows `services.swpc.noaa.gov` + `api.wheretheiss.at`; add `db.satnogs.org` + `api.n2yo.com` (latter only used server-side) if proxy goes direct from web (it won't — server proxy).
