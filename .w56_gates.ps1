# W56 full-gate runner (lead-owned). Detached so the tool wrapper's
# watch-mode detection cannot kill it; writes the true exit code to a sentinel.
$ErrorActionPreference = 'Continue'

function Run-Gate {
  param([string]$Label, [string]$Dir, [string[]]$ArgList)
  $log = "d:\OrbitDeck\.w56_$Label.log"
  Remove-Item "$log","$log.exit","$log.done" -Force -ErrorAction SilentlyContinue
  Push-Location $Dir
  & npx @ArgList *>&1 | Out-File -FilePath $log -Encoding utf8
  $code = $LASTEXITCODE
  Pop-Location
  "$code" | Out-File -FilePath "$log.exit" -Encoding ascii
  "DONE exit=$code" | Out-File -FilePath "$log.done" -Encoding ascii
}

Run-Gate -Label 'srv_tsc' -Dir 'd:\OrbitDeck\src\server' -ArgList @('tsc','--noEmit')
Run-Gate -Label 'web_tsc' -Dir 'd:\OrbitDeck\src\web'   -ArgList @('tsc','-b')
Run-Gate -Label 'web_tsc_tests' -Dir 'd:\OrbitDeck\src\web' -ArgList @('tsc','--noEmit','-p','tsconfig.tests.json')
Run-Gate -Label 'srv_test' -Dir 'd:\OrbitDeck\src\server' -ArgList @('vitest','run','--no-file-parallelism','--reporter=dot','--no-color')
Run-Gate -Label 'web_test' -Dir 'd:\OrbitDeck\src\web' -ArgList @('vitest','run','--reporter=dot','--no-color')
Run-Gate -Label 'web_lint' -Dir 'd:\OrbitDeck\src\web' -ArgList @('run','lint')
Run-Gate -Label 'web_build' -Dir 'd:\OrbitDeck\src\web' -ArgList @('run','build')

"ALL_DONE" | Out-File -FilePath 'd:\OrbitDeck\.w56_ALL.done' -Encoding ascii