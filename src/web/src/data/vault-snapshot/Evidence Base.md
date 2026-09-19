---
tags: [evidence, human-factors]
updated: 2026-08-26
---

# Evidence Base — Human Factors & Training

The sourced foundation for the problem statement (replaces the broken C2/C3 citations).

## The one primary source that exists

**Bruno, Welz, Barnes & Sherif — "Analyzing Human Errors in Flight Mission Operations" (SOAR 1992; NASA NTRS 19940007062)**
- JPL/Caltech + CSU Northridge analysis of **1,580 Incident Surprise Anomaly reports**
- Missions: Voyager & Magellan, **1977–1991**
- Finding: **38% of ISA reports involve human error** in flight operations
- ✅ Verified by direct NTRS API fetch, Aug 26 2026
- ❌ No ESA counterpart study exists — never cite "NASA/ESA incident reviews"

## Government training-duration baselines

| Source | Finding | Ref |
|---|---|---|
| NASA SFRM for ISS Ops | ISS flight-controller training spans **18 months** | NTRS 20100035175 |
| Mentoring SFRM (ISS) | MOD faces multi-year certification challenge | NTRS 20080046153 |
| FC Certification balance | Operator-years-in-training documented as cost driver | NTRS 20110016717 |
| ATV/ISS FC Training (SpaceOps 2012) | ATV control-team campaigns started **6 months pre-launch** | AIAA 2012-1275590 |
| Akima job posting (US) | Structured Trainee→Operator→Controller ladder = months-scale | Indeed fetch Aug 2026 |
| DLR GSOC Spacecraft Ops Course | Counter-example: core content compresses to **5 days** (basics only) | GSOC course page |

## What does NOT exist (be honest in Q&A)

- No published commercial-smallsat onboarding duration
- Zero support anywhere for "8–10 weeks with rehearsal" — it is our hypothesis
- No modern-era (constellation) operator-error rate published
- Aviation sim-effectiveness literature supports the *mechanism*, not a space-specific number

## How to use this honestly

1. Problem: "NASA's largest ops-incident review found 38% of anomalies trace to human error. That was 1991. Nobody has measured it since — because nobody instrumented rehearsal."
2. Baseline: "Where missions are complex, qualification takes a year+ (ISS: 18 months documented)."
3. Hypothesis: "We believe structured rehearsal cuts time-to-qualified-console materially. Our pilot measures it."
4. Product tie: "Every AAR log we generate builds the first modern dataset on operational readiness."

## Academic landscape (from literature sweep)

All relevant work 2019–2026 is academic prototypes, no commercial systems:
SmallSatSim (MuJoCo close-sim), CU Boulder VR/3D remote-ops monitoring study (n=33), Embry-Riddle game-based ground-control VR, Heinrich/McAndrew/Pretty 2021 human-factors-in-satellite-ops HCI work, Telespazio computational training studies. Key groups: DLR, ESOC, NASA GSFC, universities.
