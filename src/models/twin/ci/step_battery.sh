#!/usr/bin/env bash
# ============================================================================
# Red-proof battery for the `verify-compiled-twin` job's step bodies.
#
# A step body that has only ever been run on the honest state has not been
# tested. This builds both matrix legs for real, runs the whole chain, then
# stages every disarm shape the G6 contract gate claims to catch and requires
# each one to go RED at the step named in the report. Exit 0 means every shape
# behaved; any MISMATCH or NO-OP mutation exits 1.
#
# NOT A CI JOB, on purpose. CI already runs the bodies this grades; running the
# grader in CI would need Docker-in-Docker or a second container build of the
# same legs. It is a maintainer tool: run it whenever a step body in that job
# changes, and record the table in the job's comment.
#
# USAGE — inside the image the job pins, so the toolchain and libm are the ones
# the golden's `# env:` rows were measured in:
#
#   node src/models/twin/ci/extract_steps.cjs /tmp/od-steps
#   docker run --rm \
#     -v "$PWD/src/models/twin:/twin:ro" \
#     -v "$PWD/src/models/twin/ci:/ci:ro" \
#     -v /tmp/od-steps:/steps:ro \
#     ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 \
#     bash -c 'STEPS_DIR=/steps TWIN_DIR=/twin bash /ci/step_battery.sh'
#
# On Windows/Git-Bash export MSYS_NO_PATHCONV=1 and pass `cygpath -w` paths to
# -v, or the container sees "C:/Program Files/Git/steps" instead of /steps.
#
# MEASURED 2026-11-07 in that image (g++ 13.3.0, CMake 3.28.3): 2 honest legs
# green, 21 attack shapes red at the expected step, 0 mismatches.
# ============================================================================
set -u
export DEBIAN_FRONTEND=noninteractive

TWIN_DIR="${TWIN_DIR:-/twin}"
STEPS="${STEPS_DIR:-/probe/steps}"
JOBS="${JOBS_DIR:-/job}"

# The 32-bit leg needs g++-multilib; stubs-32.h is the file its absence breaks.
if ! command -v cmake >/dev/null 2>&1 || ! command -v g++ >/dev/null 2>&1 || [ ! -f /usr/include/gnu/stubs-32.h ]; then
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "need cmake, g++ and g++-multilib — run this inside the pinned ubuntu:24.04 container" >&2
    exit 1
  fi
  apt-get update -qq >/dev/null 2>&1
  apt-get install -yqq --no-install-recommends cmake g++ g++-multilib make >/dev/null 2>&1
fi
echo "toolchain: $(g++ --version | head -1) | $(cmake --version | head -1)"

# A stale or partial extraction must not be graded as if it were the shipped
# job: a missing 08.sh would make every "expect red at 08" row pass for the
# wrong reason.
for st in 01 02 03 04 05 06 07 08; do
  if [ ! -f "$STEPS/$st.sh" ]; then
    echo "missing $STEPS/$st.sh — run extract_steps.cjs against the current ci.yml first" >&2
    exit 1
  fi
done

rm -rf "$JOBS"; mkdir -p "$JOBS"

FAIL_TOTAL=0

# --------------------------------------------------------------- build a leg
build_leg() { # build_leg <dir> <bits>
  local dir="$1"
  local bits="$2"
  mkdir -p "$dir"
  ( cd "$TWIN_DIR" && cp ./*.cpp ./*.h ./*.txt "$dir"/ ) || return 1
  ( cd "$dir" && BITS="$bits" bash "$STEPS/02.sh" >cfg.log 2>&1 && \
    BITS="$bits" bash "$STEPS/03.sh" >bld.log 2>&1 ) || {
      echo "BUILD FAILED in $dir"; tail -20 "$dir/cfg.log" "$dir/bld.log"; return 1;
    }
  return 0
}

# --------------------------------------------------------------- run the steps
run_steps() { # run_steps <dir> <bits> "04 05 07 08" -> echoes "<rc> <first-red-step>"
  local dir="$1"
  local bits="$2"
  local list="$3"
  local st out rc
  for st in $list; do
    out="$(cd "$dir" && BITS="$bits" bash "$STEPS/$st.sh" 2>&1)"
    rc=$?
    if [ $rc -ne 0 ]; then echo "$rc $st"; return; fi
  done
  echo "0 none"
}

report() { # report <case> <expect-step|none> <got-step> <rc>
  local verdict
  if [ "$2" = "$3" ]; then verdict="ok"; else verdict="MISMATCH"; FAIL_TOTAL=$((FAIL_TOTAL+1)); fi
  printf '%-42s expect-red-at=%-6s got-red-at=%-6s rc=%-3s %s\n' "$1" "$2" "$3" "$4" "$verdict"
}

# --------------------------------------------------------------- mutations
golden() { echo "$1/parity_golden.txt"; }

# A mutation that does not mutate is this battery's own vacuity bug. The first
# run reported three MISMATCH rows that were really seds which never matched:
# parity_golden.txt is CRLF, so `^hash$` cannot see the \r. Every edit below now
# proves it changed the file before the result is graded, and the value-line
# seds anchor on the prefix only, leaving the line ending intact.
mutate() { # mutate <file> <sed-expr>
  local f="$1"
  local expr="$2"
  cp "$f" "$f.pre"
  sed -i -E "$expr" "$f"
  if cmp -s "$f" "$f.pre"; then
    echo "MUTATION NO-OP: sed '$expr' did not change $f" >&2
    rm -f "$f.pre"
    FAIL_TOTAL=$((FAIL_TOTAL+1))
    return 1
  fi
  rm -f "$f.pre"
  return 0
}

shim() { # shim <dir> <sed-expr> <rc-mode: real|0|1>
  # Split declarations: `local` is a builtin, so ALL its arguments expand before
  # any is assigned — `local dir=$1 bin=$dir/...` reads an unbound $dir under
  # set -u, which killed the first run before the shim attacks.
  local dir="$1"
  local expr="$2"
  local mode="$3"
  local bin="$dir/build/verify_twin"
  [ -f "$bin.real" ] || mv "$bin" "$bin.real"
  {
    echo '#!/usr/bin/env bash'
    echo 'd="$(cd "$(dirname "$0")" && pwd)"; real="$d/verify_twin.real"'
    # --fp-env must stay real: the gate cross-checks the verdict's key against
    # it, so shimming both would let a lie agree with itself.
    echo 'for a in "$@"; do [ "$a" = "--fp-env" ] && exec "$real" "$@"; done'
    echo 'out="$("$real" "$@" 2>&1)"; rc=$?'
    echo "printf '%s\n' \"\$out\" | sed -E '$expr'"
    if [ "$mode" = real ]; then echo 'exit $rc'
    elif [ "$mode" = 0 ];  then echo 'exit 0'
    else echo 'exit 1'; fi
  } > "$bin"
  chmod +x "$bin"
}

# ============================================================ honest baselines
echo "--- honest runs (the whole step chain, real build) --------------------"
build_leg "$JOBS/p64" 64 || exit 1
build_leg "$JOBS/p32" 32 || exit 1

# 06 (ctest) runs only in the pristine dirs: `cp -a` carries build/CTestTestfile.cmake
# with its absolute paths, so a copied tree would test the ORIGINAL binary and
# every attack on it would be graded against the wrong engine.
for b in 64 32; do
  got="$(run_steps "$JOBS/p$b" "$b" "04 05 06 07 08")"
  report "honest-$b-bit (steps 04-08)" none "${got#* }" "${got% *}"
done

# ============================================== attacks: expect RED at a step
echo "--- attacks (each must go RED, at the named step) ---------------------"

# 1. the matrix leg is not the bitness it claims: a 64-bit build labelled 32.
got="$(run_steps "$JOBS/p64" 32 "04 07 08")"
report "leg-bitness-lie (64 binary, BITS=32)" 04 "${got#* }" "${got% *}"

# 2-4. missing inputs (08 alone; 07's only input is the golden, covered below).
for kind in golden tsv bin; do
  rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
  case $kind in
    golden) rm -f "$JOBS/a/parity_golden.txt" ;;
    tsv)    rm -f "$JOBS/a/parity_golden_ts.txt" ;;
    bin)    rm -f "$JOBS/a/build/verify_twin" ;;
  esac
  got="$(run_steps "$JOBS/a" 64 "08")"
  report "missing-$kind (step 08 isolated)" 08 "${got#* }" "${got% *}"
done

# 5. value line turned into a comment -> zero value lines. 07 catches it first;
#    08 must catch it too, so both orders are run.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" 's/^d9fc6b24cd4adac0/# d9fc6b24cd4adac0/'
got="$(run_steps "$JOBS/a" 64 "07 08")"; report "zero-value-lines (07 then 08)" 07 "${got#* }" "${got% *}"
got="$(run_steps "$JOBS/a" 64 "08")";    report "zero-value-lines (08 isolated)" 08 "${got#* }" "${got% *}"

# 6. disarm-by-append of a second VALUE LINE.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
printf '165f6848cbd8cc06\n' >> "$(golden "$JOBS/a")"
got="$(run_steps "$JOBS/a" 64 "07 08")"; report "two-value-lines (07 then 08)" 07 "${got#* }" "${got% *}"
got="$(run_steps "$JOBS/a" 64 "08")";    report "two-value-lines (08 isolated)" 08 "${got#* }" "${got% *}"

# 7. the hand-tune trap: the value line replaced by the C++ measurement. This is
#    the one edit that makes G6 print MATCH, so 08's golden==TS-vector check is
#    the only thing standing between it and a green parity claim.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" 's/^d9fc6b24cd4adac0/00fff8b8c443fbd3/'
got="$(run_steps "$JOBS/a" 64 "08")"; report "hand-tuned-golden-to-cpp (08)" 08 "${got#* }" "${got% *}"

# 8. disarm-by-deletion of every `# env:` row.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" '/^# env: id=/d'
got="$(run_steps "$JOBS/a" 64 "07 08")"; report "no-env-rows (07 then 08)" 07 "${got#* }" "${got% *}"
got="$(run_steps "$JOBS/a" 64 "08")";    report "no-env-rows (08 isolated)" 08 "${got#* }" "${got% *}"

# 9. disarm-by-skip: rows present, none matching this build's key. 07 passes
#    (the artifact is well-formed) and 08's strict flag is what makes it red.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" 's/libm=[0-9a-f]{8}/libm=deadbeef/'
got="$(run_steps "$JOBS/a" 64 "07 08")"; report "unregistered-key strict (07 passes, 08)" 08 "${got#* }" "${got% *}"

# 10. disarm-by-stale-scheme: rows rewritten to the retired env-1 key format.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" 's/^# env: id=env-2:/# env: id=env-1:/'
got="$(run_steps "$JOBS/a" 64 "07 08")"; report "stale-scheme-env-1 (07 then 08)" 07 "${got#* }" "${got% *}"

# 11. build drift: the row for THIS key claims a different value.
rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
mutate "$(golden "$JOBS/a")" 's/(width=64.*)cpp=00fff8b8c443fbd3/\1cpp=0000000000000001/'
got="$(run_steps "$JOBS/a" 64 "08")"; report "build-drift-row-value (08)" 08 "${got#* }" "${got% *}"

# 12-18. shimmed harness — shapes no data file can produce.
shim_attack() { # shim_attack <label> <sed> <rc-mode> <steps> <expect>
  rm -rf "$JOBS/a"; cp -a "$JOBS/p64" "$JOBS/a"
  shim "$JOBS/a" "$2" "$3"
  got="$(run_steps "$JOBS/a" 64 "$4")"
  report "$1" "$5" "${got#* }" "${got% *}"
}
shim_attack "shim: no G6 RESULT line"      '/G6 RESULT/d'                  real "08" 08
shim_attack "shim: verdict MATCH"          's/FAIL — reproducibility/MATCH — bit-identity/' real "08" 08
shim_attack "shim: FAIL but exit 0"        ''                              0    "08" 08
shim_attack "shim: FAIL printed but 0 assertions failed" 's/assertions passed, 1 failed/assertions passed, 0 failed/' real "08" 08
shim_attack "shim: harness reads other ts" 's/ts value line: [0-9a-f]+/ts value line: aaaaaaaaaaaaaaaa/' real "08" 08
shim_attack "shim: id disagrees with fp-env" 's/^    id +: env-[0-9]+:.*/    id         : env-2:width=64,math=x87,eval=2,contract=undeclared,libc=unknown,libm=00000000/' real "08" 08
shim_attack "shim: unknown verdict token"  's/G6 RESULT: FAIL/G6 RESULT: PROBABLY-FINE/' real "08" 08

echo "------------------------------------------------------------------------"
echo "attack shapes that did not behave as expected: $FAIL_TOTAL"
[ "$FAIL_TOTAL" = 0 ] || exit 1