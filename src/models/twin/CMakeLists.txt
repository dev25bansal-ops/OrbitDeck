cmake_minimum_required(VERSION 3.16)
project(orbitdeck_twin VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# I5: Compiled twin fallback — builds when MATLAB Production Server not available
# Target: liborbitdeck_twin.so (Linux) / orbitdeck_twin.dll (Windows)

# W29-4/TWN-4: static-link escape hatch — consumers that compile the model TU
# directly (no DLL) can define ORBITDECK_TWIN_STATIC to skip
# dllexport/dllimport on Windows. Default OFF keeps the documented
# ORBITDECK_TWIN_EXPORTS / dllimport behavior.
option(ORBITDECK_TWIN_STATIC "Disable DLL import/export (static linking)" OFF)

add_library(orbitdeck_twin SHARED orbitdeck_twin_model.cpp)

target_include_directories(orbitdeck_twin PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

if(ORBITDECK_TWIN_STATIC)
  target_compile_definitions(orbitdeck_twin PUBLIC ORBITDECK_TWIN_STATIC)
else()
  # TWN-4: export the extern "C" facade + C++ class for Node gRPC / Python ctypes binding
  target_compile_definitions(orbitdeck_twin PRIVATE ORBITDECK_TWIN_EXPORTS)
endif()

# Warnings
if(MSVC)
  target_compile_options(orbitdeck_twin PRIVATE /W4)
else()
  target_compile_options(orbitdeck_twin PRIVATE -Wall -Wextra -Wpedantic -O2)
endif()

# ---------------------------------------------------------------------------
# FP-ENV — the floating-point environment the golden hashes are only valid in.
#
# Measured 2026-11-06 on THIS box with the only toolchain installed (winlibs
# i686-posix-dwarf GCC 15.2.0, mingw-w64msvcrt-13.0.0): the SAME source at the
# SAME optimization produced THREE different G6 hashes depending on build
# topology and FP backend alone:
#
#   cmake shared lib + exe (this file, Release/-O2)   9b83876768baa1ba
#   both TUs compiled static, default math            44e324f70c1d39c7
#   both TUs compiled static, -msse2 -mfpmath=sse     165f6848cbd8cc06
#
# -O0, -O2 and -O3 gave the SAME value inside each pair, so optimisation level
# was not the variable — the x87 register stack was. On i686 GCC keeps doubles
# in 80-bit x87 registers, so anything that changes a store/reload point
# (dllimport blocking inlining across the facade, a different libm) changes the
# rounded result, and a bit-exact hash changes with it. x86_64 mandates SSE2,
# where every double is a true IEEE-64 value, which is why the recorded
# measurements agreed across GCC 16.2 / clang 22.1.5 / MSVC 14.44 — that
# agreement was evidence of "same 64-bit ABI", not evidence that the hash is
# build-independent. parity_golden.txt's header claimed the stronger thing;
# see its FP-ENV section.
#
# -msse2 -mfpmath=sse pins the backend on 32-bit x86 so the hash stops being a
# function of build topology. -ffp-contract=off stops GCC fusing a*b+c into an
# FMA — it does that by default even at -O2 without -ffast-math, so a build for
# an FMA-capable microarch (x86-64-v3/v4, -march=native) would silently produce
# a different golden hash on 64-bit too.
# ---------------------------------------------------------------------------
if(MSVC)
  set(ORBITDECK_FP_CONTRACT "")
  set(ORBITDECK_FP_BACKEND "")
  # MSVC is left declaring nothing on purpose: /fp:precise does not contract,
  # but that is an inference about a compiler default, not a flag this file
  # passed. Its builds therefore key as contract=undeclared until measured.
  set(ORBITDECK_FP_CONTRACT_DEF "")
  if(CMAKE_SIZEOF_VOID_P EQUAL 4)
    set(ORBITDECK_FP_BACKEND /arch:SSE2)
  endif()
else()
  set(ORBITDECK_FP_CONTRACT -ffp-contract=off)
  set(ORBITDECK_FP_BACKEND "")
  # W60: `-ffp-contract=off` is a FLAG, and a flag is not observable from a
  # predefine (__FP_CONTRACT__ is undefined for both the default and the off
  # build on GCC 15.2.0 — measured). verify_twin keys its golden rows on the
  # contract axis, so the build system has to DECLARE it; without this define
  # every build here would key as contract=undeclared and the golden could
  # never be registered against the configuration it actually ships in.
  set(ORBITDECK_FP_CONTRACT_DEF ORBITDECK_FP_CONTRACT_OFF=1)
  if(CMAKE_SIZEOF_VOID_P EQUAL 4)
    set(ORBITDECK_FP_BACKEND -msse2 -mfpmath=sse)
    message(STATUS "FP-ENV: 32-bit target — SSE2 math pinned (-msse2 -mfpmath=sse). "
                   "The G6 hash on i686 is NOT expected to equal the recorded 64-bit values.")
  endif()
endif()

target_compile_options(orbitdeck_twin PRIVATE ${ORBITDECK_FP_CONTRACT} ${ORBITDECK_FP_BACKEND})
target_compile_definitions(orbitdeck_twin PRIVATE ${ORBITDECK_FP_CONTRACT_DEF})

# TWN-1/W29-4: test harness. verify_twin includes the public header
# (orbitdeck_twin_model.h) ONLY and links this shared library — the old
# '#include "orbitdeck_twin_model.cpp"' duplicated every definition into the
# test TU and collided with the shared-lib link below.
option(ORBITDECK_BUILD_TESTS "Build validation harness" ON)

# Fail the harness on the TypeScript/C++ parity gate (default ON). Since
# parity_golden.txt exists (committed, holding the TS vector), the default
# run fails G6 by VALUE MISMATCH, not by absence.
option(ORBITDECK_REQUIRE_TS_CPP_PARITY "Enforce the TS/C++ parity gate (G6) in verify_twin" ON)
if(ORBITDECK_BUILD_TESTS)
  add_executable(verify_twin verify_twin.cpp)
  target_link_libraries(verify_twin PRIVATE orbitdeck_twin)
  # FP-ENV: the harness must be built in the same floating-point environment as
  # the library it hashes, or a future check that does arithmetic here rather
  # than calling into the DLL would disagree with itself across targets.
  target_compile_options(verify_twin PRIVATE ${ORBITDECK_FP_CONTRACT} ${ORBITDECK_FP_BACKEND})
  target_compile_definitions(verify_twin PRIVATE ${ORBITDECK_FP_CONTRACT_DEF})

  # TWN-4: register the harness with CTest (non-zero exit code fails the test)
  enable_testing()

    # TWO entries, not one. With a single `verify_twin` test labelled
    # "determinism;parity", `ctest -LE parity` excluded the ONLY registered
    # test — measured 2026-11-06: it found zero tests, printed
    # "No tests were found!!!" and exited 0. CI has run that step in exactly
    # this shape and it has never asserted anything.
    # docs/continuous-build/ENHANCEMENTS_FEATURES_AND_TESTING.md:163-164
    # records the no-op as **Fixed** by "a second `--determinism-only` entry";
    # that flag did not exist in verify_twin.cpp, so the documented cure for a
    # "gate that cannot fail" was itself unrunnable. Both halves land now: the
    # flag (verify_twin.cpp argument handling) and this entry.
    #
    # determinism entry — every gate except the G6 comparison, in ANY build
    # configuration, so `-LE parity` exercises real assertions instead none.
    add_test(NAME verify_twin_determinism
             COMMAND verify_twin --determinism-only)
    set_tests_properties(verify_twin_determinism PROPERTIES LABELS "determinism")

    # parity entry — the golden path enforces G6. RED by VALUE MISMATCH on a
    # clean checkout: parity_golden.txt EXISTS (committed) and holds the
    # TypeScript vector d9fc6b24cd4adac0, so this compares the C++ hash against
    # it and fails by mismatch — the two engines intentionally diverge
    # (recovery semantics + noise term, and see the FP-ENV block above: the C++
    # value is only meaningful inside a declared floating-point environment).
    # The label keeps the parity decision visible instead of silently absent:
    #   ctest -LE parity        # everything except the known-red cross-language gate
    add_test(NAME verify_twin_parity
             COMMAND verify_twin "${CMAKE_CURRENT_SOURCE_DIR}/parity_golden.txt")
    set_tests_properties(verify_twin_parity PROPERTIES LABELS "parity")

    # Third entry: the argument contract itself. Before 2026-11-06 every
    # argument was opened as a golden path, so `verify_twin --any-typo` ran as
    # "golden not found" — and in a descope build that is a GREEN exit 0. This
    # test passes only while a bad flag exits non-zero, so the hole cannot be
    # reintroduced quietly (WILL_FAIL is the assertion, not a tolerance).
    add_test(NAME verify_twin_rejects_flags_as_paths
             COMMAND verify_twin --deterministic)
    set_tests_properties(verify_twin_rejects_flags_as_paths
                         PROPERTIES LABELS "determinism" WILL_FAIL TRUE)

    # W60 — the FP-ENV stamp, as three more entries rather than as prose.
    #
    # The key itself. `--fp-env` prints the environment id this build would
    # register a golden row under; asserting its SHAPE here means a malformed
    # or silently-changed key is caught before a measurement is ever committed
    # against it. CMake regexes have no counted repetition, so the hex fields
    # are matched as `[0-9a-f]+` — the shape check that matters is the field
    # order and the `env-2:` scheme, because the scheme prefix is what makes a
    # row re-readable after the key format changes. env-2 added the libc axis
    # and a large-argument libm grid after msvcrt-i686 and glibc-i386 were
    # measured sharing one env-1 key while producing different hashes.
    add_test(NAME verify_twin_fp_env_key
             COMMAND verify_twin --fp-env)
    set_tests_properties(verify_twin_fp_env_key PROPERTIES
      LABELS "determinism"
      PASS_REGULAR_EXPRESSION "env-2:width=[0-9]+,math=[a-z0-9]+,eval=[0-9a-z]+,contract=[a-z]+,libc=[a-z]+,libm=[0-9a-f]+"
      FAIL_REGULAR_EXPRESSION "FAIL|error:")

    # The golden as an artifact. Runs no engine and hashes nothing, so this is
    # green or red on EVERY platform — which is what makes the tri-state gate
    # interpretable: "no env rows" must be a build-independent failure, not a
    # state that only appears on the one machine someone happened to test.
    add_test(NAME verify_twin_golden_artifact
             COMMAND verify_twin --check-golden "${CMAKE_CURRENT_SOURCE_DIR}/parity_golden.txt")
    set_tests_properties(verify_twin_golden_artifact PROPERTIES LABELS "determinism")

    # The evaluation itself, strict. Labelled parity like the non-strict entry:
    # `ctest -LE parity` keeps the default run green, and CI runs this one BY
    # NAME so "unregistered environment" is a failure there instead of a quiet
    # skip. Without this entry, --require-registered-env would be a flag no
    # build exercises — the same shape as the `--determinism-only` entry the
    # docs once claimed existed but did not.
    add_test(NAME verify_twin_parity_strict
             COMMAND verify_twin "${CMAKE_CURRENT_SOURCE_DIR}/parity_golden.txt" --require-registered-env)
    set_tests_properties(verify_twin_parity_strict PROPERTIES LABELS "parity")

    # Argument SEMANTICS, not just argument SHAPE: --require-registered-env
    # without a golden would leave G6 on its no-golden branch and report a
    # failure that has nothing to do with the flag's purpose. Exit 2 is
    # non-zero, so WILL_FAIL is the assertion.
    add_test(NAME verify_twin_rejects_registered_env_without_golden
             COMMAND verify_twin --require-registered-env)
    set_tests_properties(verify_twin_rejects_registered_env_without_golden
                         PROPERTIES LABELS "determinism" WILL_FAIL TRUE)

    # The JS/C++ bit-identity claim is NOT currently provable (see the PARITY
    # note in verify_twin.cpp). Turning this OFF formally descopes the claim so
    # the harness can go green again -- but every document must then stop
    # claiming parity. That is an owner decision, not a build convenience.
    if(NOT ORBITDECK_REQUIRE_TS_CPP_PARITY)
        target_compile_definitions(verify_twin PRIVATE ORBITDECK_DESCOPE_TS_CPP_PARITY=1)
        message(STATUS "verify_twin: TypeScript/C++ parity claim is FORMALLY DESCOPED for this build.")
        message(STATUS "              Every document must stop claiming the twins are numerically identical.")
    endif()
endif()

install(TARGETS orbitdeck_twin
  LIBRARY DESTINATION lib
  ARCHIVE DESTINATION lib
  RUNTIME DESTINATION bin
)
