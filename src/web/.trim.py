import io

P = 'src/scenarios/campaignOrchestrator.test.ts'
s = io.open(P, encoding='utf-8').read()

# The existing file already imports describe/it/expect/vi/beforeEach/afterEach and
# declares the file-level beforeEach/afterEach. Remove the duplicated import block,
# the duplicated helper name collisions, and the duplicated hooks from the appended half.
start = s.index("import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';", s.index('K2-10: the AARRecord.scenarioId'))
end = s.index("describe('W59 (ISS-21): a non-finite caller metric never reaches the AAR record'")
s = s[:start] + s[end:]

# The appended helpers shadow nothing, but `started`/`makeScenario` are new names -- keep them.
io.open(P, 'w', encoding='utf-8', newline='').write(s)
print('trimmed duplicated imports/hooks')