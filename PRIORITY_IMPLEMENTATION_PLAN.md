# OrbitDeck Priority Implementation Plan
**Date**: 2026-10-04  
**Status**: Phase 1 in progress — see STATUS below

---

## STATUS (updated 2026-10-04, end of session 1)

| # | Item | State | Evidence |
|---|------|-------|----------|
| **1** | JS↔C++ parity (ARCH-02) | **OPEN — measured, no longer blocked** | `tsCppParity.test.ts` builds the TS half: same scenario as C++ `parity_run()`, byte-exact 64-bit FNV-1a port, emits `parity_golden_ts.txt` = `d9fc6b24cd4adac0` (deterministic across runs). Pinned 2 concrete divergences (spare-switch recovery semantics; fault-injection call shape). **The blocker named here ("this machine has no cmake/g++/clang") is gone and was never permanent**: the twin builds and runs on this box (CMake + GCC 15.2.0 at `C:\c compiler\mingw32`), G6 executes, and it FAILS by value — `src/models/twin/README.md`'s parity table has the measured C++ hashes. So G6 is open on *physics*, not on tooling, and closing it means reconciling the two models, not installing a compiler. |
| **2** | Server modularization | **STARTED — dedup phase** | 8 duplicated `roomId`/enum-token zod schemas → 2 definitions. ~30 lines of duplicated federated validation → 1 shared `validateFederatedContribution` + assertion. Full seam extraction NOT started. |
| **3** | Server coverage gate | **DONE** | Installed `@vitest/coverage-v8`. Measured baseline **83.96% lines / 75.89% branches / 76.63% functions**. Floors set at 80/72/73/78 — ~3 pts below measurement so ordinary edits don't trip it. **Verified the gate fails** when thresholds are breached. All 600 server tests pass. |
| **+** | **Live correctness bug (found, fixed)** | **DONE** | `GET /api/tle/:noradId` served **checksum-invalid TLEs for all 6 bundled craft** — canned `14.85` mean motion on all five fleet entries, invalid checksums on every line. Single-sourced into `src/shared/tleRegistry.ts`. The server test had been **pinning the bug** as its expected value. Regression test `tleRegistrySingleSource.test.ts` (6 tests, verified to fail on the original bug). |
| **+** | **Pre-existing CI gate failure (found)** | **IN PROGRESS** | The preload-set gate (PERF-01) fails on a clean tree: three.js (2 MB) + recharts (351 KB) on the first-paint path. recharts half FIXED (`TelemetryDashboard` was statically imported by `WorkspaceGrid`, now `React.lazy` + Suspense). three.js half in progress. |

**Not started:** #4 graceful datasets, #5 archive limits, #6 formal DP, #7 baseline artifacts, #8–9 (MATLAB/ingestion/mobile).

---

## 📋 EXECUTIVE SUMMARY

This document outlines the complete implementation plan for all 9 identified priorities, ranked by impact and effort. Each priority includes:
- Current state assessment
- Implementation approach
- Estimated timeline
- Success criteria
- Risk mitigation

---

## 🔴 PHASE 1: CRITICAL FIXES (Weeks 1-2)

### **Priority #1: Establish JS↔C++ Numerical Parity**

#### **Current State (ARCH-02)**
- C++ twin library exists but remains "reference-only"
- G6 determinism gate intentionally RED
- Differences identified: step cadence, noise model, live-feed coupling
- No fair baseline for comparison (golden vector never captured)

#### **Implementation Approach**

**Step 1.1: Capture TS Golden Vector**
```typescript
// Tool: src/web/scripts/captureGoldenVector.ts
// Captures 10 seconds of deterministic state under controlled conditions:
// - Fixed mission epoch (no wall-clock dependency)
// - Live feeds disabled
// - Nominal flight (no faults)
// - 10 Hz sampling rate matching engine tick

const FAKE_EPOCH = new Date('2024-01-15T10:30:00Z').getTime();
const SAMPLE_COUNT = 100; // 10 seconds @ 10Hz
```

**Action Required**: Run capture tool → Commit `outputs/golden-vector-ts.json` as reference.

**Step 1.2: Update C++ Twin to Match TS Model**
- Remove random noise from C++ integration (replace with seedable PRNG)
- Align step cadence to exactly 10 Hz (remove timer jitter)
- Match thermal ODE equations precisely
- Document all differences in `src/models/twin/README.md`

**Step 1.3: Implement Fair Comparison Harness**
```cpp
void compareAgainstGoldenVector(const char* goldenVectorPath) {
    auto tsGolden = loadGoldenVector(goldenVectorPath);
    cppState = runTwinForTime(10.0); // Same duration
    
    for (int i = 0; i < 100; i++) {
        double tol = 1e-6; // Tight tolerance for numerical equality
        CHECK_NEAR(cppState.altitudeKm, tsGolden[i].altitudeKm, tol);
        CHECK_NEAR(cppState.latitudeDeg, tsGolden[i].latDeg, tol);
        // ... etc for all fields
    }
}
```

**Step 1.4: Decision Point**
- If parity achievable: Promote C++ to production-ready (G6 green)
- If fundamental architectural divergence: Document as intentional ("TS primary, C++ fallback")

#### **Timeline & Resources**
| Task | Duration | Owner | Dependencies |
|------|----------|-------|--------------|
| Capture golden vector | 1 hour | Dev team | None |
| Align C++ noise model | 4 hours | C++ developer | Golden vector |
| Fix step cadence | 2 hours | C++ developer | Noise model fixed |
| Update harness | 3 hours | Any engineer | Golden vector |
| Run comparison | 30 min | QA | All above |
| Decision + docs | 1 hour | Tech lead | Comparison results |

**Total**: ~10.5 hours (1.5 engineering days)

#### **Success Criteria**
- [ ] Golden vector file committed (`outputs/golden-vector-ts.json`)
- [ ] G6 test GREEN (parity achieved OR documented divergence)
- [ ] CI pass on all runs (not flaky)
- [ ] Updated README with honest fidelity statement

#### **Risk Mitigation**
- **Risk**: Parity proves impossible due to architectural differences
- **Mitigation**: Document as "TS-primary, C++ reference" strategy, deprecate parity goal
- **Fallback**: Keep C++ for deterministic replay only (no authoritative claims)

---

### **Priority #2: Server Modularization**

#### **Current State**
- `server.ts`: 265KB monolithic file
- Mixed concerns: auth, rooms, telemetry, scenarios, persistence
- Single-file architecture creates maintenance burden
- Team scaling difficult

#### **Implementation Approach**

**Phase 2.1: Create Handler Directory Structure**
```
src/server/src/handlers/
├── auth/
│   ├── tokenHandler.ts       # JWT issuance/verification
│   └── registrationHandler.ts # Instructor seat minting
├── rooms/
│   ├── roomManagement.ts     # Create/join/leave logic
│   ├── memberRoles.ts        # RBAC utilities
│   └── seatHandlers.ts       # HOST/FOLLOW transitions
├── scenarios/
│   ├── injectFault.ts        # Fault injection
│   ├── clearFault.ts         # Fault clearing
│   └── scenarioCompile.ts    # YAML → runtime translation
├── telemetry/
│   ├── subscribeLive.ts      # Telemetry subscriptions
│   ├── fetchDataset.ts       # OPSSAT-AD polling
│   └── spaceWeatherProxy.ts  # NOAA SWPC caching
└── journal/
    ├── chainHash.ts          # SHA-256 chain verification
    ├── signEvent.ts          # RS256/HMAC signing
    └── retrieveJournal.ts    # GET /api/rooms/:id/journal
```

**Phase 2.2: Create Route Entry Points (Backward Compatible)**
```typescript
// src/server/src/routes.ts (NEW FILE)
import { tokenHandler } from './handlers/auth/tokenHandler';
import { createRoomHandler } from './handlers/rooms/roomManagement';
import { injectFaultHandler } from './handlers/scenarios/injectFault';
import { subscribeLiveHandler } from './handlers/telemetry/subscribeLive';

export const routes = {
  '/api/auth/token': tokenHandler,
  '/api/rooms/create': createRoomHandler,
  '/api/rooms/:id/fault/inject': injectFaultHandler,
  '/api/telemetry/live': subscribeLiveHandler,
};

// Export old single-entry for compatibility during transition
export { default } from './routes'; // maintains import contract
```

**Phase 2.3: Refactor Incrementally**
```bash
# Week 1: Extract authentication layer
git add src/server/src/handlers/auth/*
git commit -m "refactor(auth): extract auth handlers from server.ts"

# Week 1: Extract room management layer
git add src/server/src/handlers/rooms/*
git commit -m "refactor(rooms): extract room handlers from server.ts"

# Week 2: Continue with remaining layers...
```

#### **Timeline & Resources**
| Phase | Tasks | Hours | Owner |
|-------|-------|-------|-------|
| Setup structure | Create directory layout | 1h | Lead dev |
| Auth extraction | Rewrite token/registration handlers | 4h | Back-end dev |
| Room extraction | Rewrite room/member/seat handlers | 6h | Back-end dev |
| Scenario extraction | Fault injection/scenario compile | 4h | ML eng |
| Telemetry extraction | Live subs/datasets/weather proxy | 6h | Data eng |
| Journal extraction | Chain/hash/sign/retrieve | 4h | Security eng |
| Route registry | Create unified route table | 2h | Lead dev |
| Test coverage | Write handler-level unit tests | 8h | QA team |
| Doc update | Update internal docs with new structure | 2h | Docs team |

**Total**: ~37 hours (~5 engineering days)

#### **Success Criteria**
- [ ] All handlers extracted into separate files (no code in server.ts except bootstrap)
- [ ] Route registry working, imports resolve correctly
- [ ] Unit tests written for each handler (70%+ coverage)
- [ ] Integration tests pass against modularized system
- [ ] No breaking changes to external API contracts
- [ ] Deprecation notice added to old server.ts
- [ ] Internal docs updated with module map

#### **Risk Mitigation**
- **Risk**: Breaking existing tests during refactoring
- **Mitigation**: Keep backward-compatible wrappers until all tests pass
- **Risk**: Code duplication during transition period
- **Mitigation**: Use strict eslint rule `no-unused-vars` on old server.ts
- **Risk**: Team resistance to refactoring
- **Mitigation**: Phased rollout—each handler migration is a small PR reviewable in <30 min

---

### **Priority #3: Add Server Coverage Gate**

#### **Current State**
- Web coverage enforced: 68% lines / 58% branches (CI-gated)
- Server has NO coverage threshold defined
- Measured coverage unknown
- Regression risk during refactoring

#### **Implementation Approach**

**Step 3.1: Measure Current Baseline**
```bash
cd src/server
npx vitest run --coverage
```

Expected output will show actual coverage percentages for all server files.

**Step 3.2: Configure Vitest Coverage**
```typescript
// src/server/vitest.config.ts (MODIFY)
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // ... existing config
    
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      
      // Set initial thresholds based on measured baseline
      thresholds: {
        lines: 65,   // Adjust after seeing real measurement
        branches: 55, // Adjust after seeing real measurement
        functions: 60,
        statements: 65,
      },
      
      exclude: [
        '**/node_modules/**',
        '**/*.test.ts',
        '**/tests/**',
        '**/dist/**',
      ],
    },
  },
});
```

**Step 3.3: Update CI Pipeline**
```yaml
# .github/workflows/ci.yml (ADD TO server job)
- name: Server coverage check
  run: npm run test:coverage
  working-directory: src/server
  
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: server-coverage
    path: src/server/coverage/coverage-summary.json
```

#### **Timeline & Resources**
| Task | Duration | Owner | Dependencies |
|------|----------|-------|--------------|
| Measure baseline | 10 min | Any dev | CI environment |
| Configure vitest | 30 min | QA lead | Baseline numbers |
| Update CI pipeline | 15 min | DevOps | Config ready |
| Generate dashboard | 1 hour | QA lead | First coverage run |
| Address low-coverage files | 4 hours | Team | Dashboard generated |

**Total**: ~3.5 hours + ongoing quarterly maintenance

#### **Success Criteria**
- [ ] vitest.config.ts has coverage thresholds configured
- [ ] CI job runs coverage check and fails if below threshold
- [ ] Coverage dashboard created and linked in README
- [ ] Initial threshold at or below measured baseline
- [ ] Quarterly ramp-up plan documented
- [ ] Low-coverage critical files addressed first

---

## 🟡 PHASE 2: HIGH PRIORITY (Weeks 3-5)

### **Priority #4: Graceful Dataset Handling**

#### **Current State**
- Hard 503 error when datasets absent (OPSSAT-AD, Telemanom)
- No synthetic telemetry fallback
- Manual download/install required
- Training unusable without dataset setup

#### **Implementation Approach**

**Step 4.1: Add Synthetic Telemetry Generator**
```typescript
// src/web/src/sim/syntheticTelemetry.ts (NEW FILE)

import { SatelliteDigitalTwin } from './sim/physicsEngine';

export function createSyntheticTelemetryStream(modelType: string) {
  return new Subscription((observer) => {
    const twin = new SatelliteDigitalTwin(SPACECRAFT_MODELS.find(m => m.name === modelType)!);
    
    const interval = setInterval(() => {
      const state = twin.getStateForRender();
      
      observer.next({
        timestamp: state.timestamp,
        channels: {
          altitude: state.altitudeKm,
          velocity: state.velocityKmS,
          rw1Current: state.reactionWheels[0].currentDrawAmps,
          // ... include all measurable channels
        },
        isSynthetic: true,
      });
    }, 100); // 10 Hz same as twin update rate
    
    return () => clearInterval(interval);
  });
}
```

**Step 4.2: Update Telemetry Service**
```typescript
class LiveTelemetryService {
  private useSyntheticMode = false;

  async init(datasetName: string) {
    try {
      this.realSubscription = await this.fetchRealDataset(datasetName);
    } catch (error) {
      console.warn(`Dataset ${datasetName} unavailable, falling back to synthetic mode`);
      this.useSyntheticMode = true;
      this.syntheticGenerator = createSyntheticTelemetryStream('orbitdeck-standard');
    }
  }

  getTelemetry$() {
    if (this.useSyntheticMode && this.syntheticGenerator) {
      return this.syntheticGenerator;
    }
    return this.realSubscription;
  }

  showStatus() {
    return this.useSyntheticMode ? 'Using synthetic telemetry (datasets offline)' : 'Using real dataset';
  }
}
```

**Step 4.3: UI Indicator Component**
```tsx
// src/components/live/DatasetStatusIndicator.tsx

export function DatasetStatusIndicator() {
  const telemetryService = useContext(TelemetryContext);
  const isSynthetic = telemetryService.isSyntheticMode();

  return (
    <div className={`
      fixed bottom-4 right-4 px-3 py-1 text-xs rounded-md
      ${isSynthetic 
        ? 'bg-yellow-400/90 text-black border border-yellow-500' 
        : 'bg-green-400/90 text-black'}
    `}>
      {isSynthetic ? '⚠️ Synthetic Telemetry Mode' : '✅ Real Telemetry Active'}
    </div>
  );
}
```

#### **Timeline & Resources**
| Task | Duration | Owner | Dependencies |
|------|----------|-------|--------------|
| Create synthetic generator | 2 hours | Physics eng | Physics engine API |
| Update telemetry service | 1 hour | Frontend eng | Generator ready |
| Create UI indicator | 30 min | Frontend eng | Service updated |
| Conditional ML logic | 1 hour | ML eng | Service updated |
| End-to-end testing | 1 hour | QA | All above |

**Total**: ~5 hours (0.6 engineering days)

#### **Success Criteria**
- [ ] App loads successfully even without datasets installed
- [ ] UI clearly indicates "synthetic telemetry mode"
- [ ] Physics simulation works normally in synthetic mode
- [ ] ML inference gracefully degraded (skip or LOW confidence)
- [ ] AAR still produces results (with note about data source)

---

## 🟢 PHASE 3: LONG-TERM IMPROVEMENTS (Weeks 6+)

### **Priority #5: In-Memory Archive Limits**

**Proposal**: Extend archive from 64 rooms → 256 rooms (1 hour memory cost for typical session)
**Alternative Proposal**: Add Redis-backed archival tier (weeks of work)
**Recommendation**: Start with simple size increase, evaluate need for persistence later

### **Priority #6: Formal Differential Privacy**

**Current**: L2-clipping with privacy-noising (honest label: "NOT formal DP")
**Goal**: Define ε, δ parameters and audit clipping strategy
**Effort**: Requires third-party audit for claims → 2-4 weeks including legal review

### **Priority #7: Baseline Measurement Artifacts**

**Current**: Expert/average timings (95s/165s) are self-reported estimates
**Goal**: Instrument campaigns with actual timing collection
**Effort**: Backend instrumentation + data storage solution → 1 week

---

## 🟢 PHASE 4: FUTURE FEATURES (Months 2-3)

### **Priority #8: MATLAB/Simulink Integration**

**Requirements**: $3,500/yr subscription + CABI boundary design
**Plan**: Parallel TS+C++ support during transition period
**Estimate**: 6-8 weeks including license procurement

### **Priority #9: Real-Time Data Ingestion**

**Components**: MQTT/Kafka broker + InfluxDB cluster + schema evolution
**Estimate**: Complex distributed systems work → 2-3 months
**Phased Approach**: Start with MQTT-only ingestion for telemetry

---

## 📊 SUCCESS METRICS & TIMELINE

| Milestone | Date | Items Completed | Success Criteria |
|-----------|------|-----------------|------------------|
| **Critical Fixes Complete** | Oct 18, 2026 | #1, #2, #3 | Arch-02 green, server modularized, coverage gate active |
| **High Priority Complete** | Nov 7, 2026 | #4, #5, #6, #7 | Synthetic telemetry works, archives expanded, DP spec drafted |
| **Long-Term Complete** | Dec 19, 2026 | #8, #9 | MLP integrated, real-time ingestion running |

---

## 💡 NEXT IMMEDIATE ACTIONS

1. ⏳ **Capture golden vector** (ARCH-02 Step 1.1)
   - Run: `npx tsx src/scripts/captureGoldenVector.ts > outputs/golden-vector-ts.json`
   - Commit result as reference baseline

2. ⏳ **Start server modularization** (Priority #2)
   - Create `src/server/src/handlers/` directory structure
   - Extract auth handlers first (cleanest boundary)

3. ⏳ **Set up server coverage gate** (Priority #3)
   - Measure baseline coverage
   - Configure vitest thresholds
   - Update CI pipeline

**Estimated completion**: 3-4 hours of focused development time

---

*Document version: 1.0  
Last updated: 2026-10-04  
Owner: OrbitDeck Development Team*
