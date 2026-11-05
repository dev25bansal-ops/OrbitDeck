# Embedding the C++ twin library in your own toolchain

## Why this matters to you

Sometimes the rehearsal platform is the destination and sometimes it is the reference implementation you want inside your own tool. The C++ twin in `src/models/twin` exists for the second case: a small, buildable dynamics library with a flat C API you can link into a simulator, a test rig or an analysis script.

Two facts decide whether it is right for you. It is **reproducible on two toolchains**. It is **not numerically identical to the browser engine**.

## What you need

- `src/models/twin` — the library source, the `extern "C"` API and the `verify_twin` harness.
- CMake and CTest, or a direct compiler invocation; the CMake build is trivial and a direct MSVC build script was used during the audit when CMake was unavailable.
- A clear decision about which engine is authoritative for your application.

## What is proven about it

**Self-determinism (gate G4).** Two identical fault and telecommand runs inside the same process produce the same hash. This is the property that matters most for a test rig: the same inputs give the same outputs, every time.

**Cross-toolchain reproducibility.** The C++ engine produces the hash `8834ee2acbb4375e` on two independent compilers — GCC/MinGW-w64 16.2 and MSVC 14.44. That is a stronger determinism claim than most research codes carry, and it means you can trust the library's outputs across build environments.

## What is not proven

**JavaScript-to-C++ parity (gate G6).** It is red by design. The TypeScript engine hashes `369edbd5274d6fe2`, the C++ engine hashes `8834ee2acbb4375e`, and a field-by-field diff of the 21,000-value vector shows exactly three fields differ per step: `rw_current[1]`, `rw_speed[1]` and `battery_soc_pct`. `rw_friction[1]` differs zero times, so the fault physics is bit-identical and the gap is recovery-tail semantics plus the seeded RW-2 noise band.

**A re-baseline that would close the gap exists but is uncommitted.** Tracked as TWIN-03 at priority P3, awaiting an owner decision.

## Step by step

1. **Build it.** Use CMake if you have it, and a direct compiler invocation if you do not — the library has no exotic dependencies. The harness is `verify_twin`.

2. **Run the harness before you link anything.** Run with a golden vector and you get G6 enforced, which fails by mismatch against the shipped TypeScript golden. Run with no golden argument and G1–G5 are enforced while G6 prints as formally descoped. Know which run you are doing.

3. **Treat the C++ engine as authoritative within its own toolchain, not as a mirror of the browser.** If your application needs browser parity, you do not have it. If your application needs a reproducible C++ dynamics library, you do.

4. **Pin the library version in your build.** Determinism is per-version; a checkpoint or golden produced before a library change will not reproduce after it.

5. **Re-run the harness in your own CI.** Cross-toolchain reproducibility is the claim; verifying it on your compiler is how you rely on it.

## Honest limits

**JS↔C++ numerical parity is NOT established.** Any claim that the two engines agree is false today. The disagreement is narrow and documented, and it is still a disagreement.

**The three differing fields are the ones a recovery-tail analysis cares about.** `battery_soc_pct` in particular is a state variable teams often depend on; if your application does, the divergence matters more than the "three fields" summary suggests.

**"Reference-only" is the shipped posture.** The JavaScript engine is the primary runtime; the C++ library exists for embedding, not as a replacement path.

**A committed dev keypair and the ADRs are not the library.** Do not assume the surrounding authentication and deployment work transfers to your embedding.

**No numerical characterisation of the divergence beyond the three named fields is published.** If you need to know how the recovery tail differs, you are measuring it yourself.

## Worked example: using it in a university test rig

A university research group wants a deterministic spacecraft dynamics model for a hardware-in-the-loop rig. They build `src/models/twin` with CMake, run `verify_twin` with no golden argument so G1–G5 enforce and G6 descopes, and confirm G4 passes — the model reproduces itself within a process. They record the hash `8834ee2acbb4375e` as their build baseline and add a CI job that rebuilds and re-hashes.

What they explicitly do **not** do is compare their rig's output against the browser console's telemetry and expect agreement. They know the three fields differ, and they have chosen the C++ engine as their authoritative model for the rig. That is the correct use: a reproducible library, embedded, with its parity limits stated up front rather than discovered during a validation campaign.