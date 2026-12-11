cmake_minimum_required(VERSION 3.16)
project(orbitdeck_twin VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
# CMAKE_CXX_STANDARD_REQUIRED ON already forces the -std flag; keep it, but do
# NOT rely on the bare set(...) for editor tooling (see below).
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# LSP / clangd compile database (fixes the false "6 errors" in editors):
# Without compile_commands.json, clangd (the C++ LSP) falls back to its
# generic command: -std=c++14, no -DORBITDECK_TWIN_EXPORTS, MSVC target.
# That reproduces 11 errors on orbitdeck_twin_model.cpp alone:
#   1x `no member named 'clamp' in namespace 'std'` (line 235; std::clamp is
#      C++17, the fallback parses as C++14), and
#   10x `dllimport cannot be applied to non-inline function definition`
#      (lines 357-401; without ORBITDECK_TWIN_EXPORTS the header declares the
#      facade dllimport, which is illegal on the definitions in the .cpp).
# The code itself is correct — g++ -std=gnu++17 -DORBITDECK_TWIN_EXPORTS and
# clang++ -std=c++17 -DORBITDECK_TWIN_EXPORTS both parse clean. Exporting the
# compilation database makes clangd/clang-tidy use the real flags (C++17,
# -DORBITDECK_TWIN_EXPORTS for the library TU, -I<source dir>) so the
# diagnostics disappear without touching production code or behaviour.
# Only enable when this project is the top level (subproject consumers keep
# their own setting). A .clangd fallback (CompileFlags) in this directory
# covers the no-build-tree case with the same flags.
if(CMAKE_PROJECT_NAME STREQUAL PROJECT_NAME)
  set(CMAKE_EXPORT_COMPILE_COMMANDS ON CACHE BOOL
      "Export compile_commands.json for clangd/clang-tidy (LSP)" FORCE)
endif()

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

  # TWN-4: register the harness with CTest (non-zero exit code fails the test)
  enable_testing()
    # G6 needs the TS-derived golden vector. Passing the path enforces the
    # gate (rather than leaving it to the missing-golden path, which only
    # hard-fails in default builds): the file exists, so this compares the
    # C++ hash against the committed TypeScript value.
    add_test(NAME verify_twin
             COMMAND verify_twin "${CMAKE_CURRENT_SOURCE_DIR}/parity_golden.txt")

    # G6 (ts-cpp parity) is the ONLY gate in this harness that is expected to be
    # RED on a clean checkout: parity_golden.txt EXISTS (committed) and holds
    # the TypeScript vector d9fc6b24cd4adac0, so the default ctest run above
    # enforces G6 and fails by VALUE MISMATCH -- the two engines intentionally
    # diverge (recovery semantics + noise term; see the PARITY note in
    # verify_twin.cpp). The label keeps the parity decision visible instead of
    # silently absent:
    #   ctest -LE parity        # everything except the known-red cross-language gate
    # The supported green build is the descope flag below (default ON enforces).
    set_tests_properties(verify_twin PROPERTIES LABELS "determinism;parity")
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
