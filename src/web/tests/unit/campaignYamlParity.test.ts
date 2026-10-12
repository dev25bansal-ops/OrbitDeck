/**
 * A11 MAJOR-1: the campaign parity gate was blind to campaigns/pslv-c59.yaml —
 * the two bundled JSON copies (src/campaigns/pslv-c59.json and
 * src/web/src/data/pslv-c59.json) could drift from the canonical YAML silently,
 * and they HAD drifted (scenario-1's success_criteria and the campaign
 * description were missing from both JSONs; reconciled into the JSONs by this
 * wave — the YAML is never edited from the JSON side).
 *
 * This suite reads the YAML straight from the repo checkout (anchored to this
 * file's location, the same pattern as the W16-style gltf asset-contract test)
 * and deep-compares normalized fields — scenario ids, T+ offsets, faults,
 * intensities, onsets, station/pass data, time limits, success criteria and the
 * campaign header — against BOTH JSON copies, reporting path-qualified diffs.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = path.resolve(__dirname, '../../../..'); // src/web/tests/unit → repo root
const YAML_PATH = path.join(REPO_ROOT, 'src', 'campaigns', 'pslv-c59.yaml');
const JSON_COPIES = [
  { label: 'src/campaigns/pslv-c59.json', file: path.join(REPO_ROOT, 'src', 'campaigns', 'pslv-c59.json') },
  { label: 'src/web/src/data/pslv-c59.json', file: path.join(REPO_ROOT, 'src', 'web', 'src', 'data', 'pslv-c59.json') },
];

/**
 * Normalize a campaign document (YAML- or JSON-parsed) into a flat
 * path → primitive map. Absent optional fields normalize to their semantic
 * defaults (missing success_criteria = [], missing aar_briefing = false) so an
 * omission never "diffs" against an explicit default.
 */
function flattenCampaign(doc: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    campaign_id: doc.campaign_id,
    title: doc.title,
    description: doc.description,
    spacecraft: doc.spacecraft,
    ground_stations: JSON.stringify(doc.ground_stations ?? []),
    'aar_baseline.expert_time_seconds': doc.aar_baseline?.expert_time_seconds,
    'aar_baseline.average_operator_time_seconds': doc.aar_baseline?.average_operator_time_seconds,
    // W59 (ISS-14): the basis qualifier is now inside the parity gate. It is the
    // one field that decides whether the 95/165 figures are presented as planning
    // estimates or as a measured standard, so a JSON copy that dropped it would
    // silently re-open the exact defect the campaign file was annotated to prevent.
    // Previously untested, it could drift independently of the numbers it qualifies.
    'aar_baseline.basis': doc.aar_baseline?.basis,
  };
  const scenarios: any[] = doc.scenarios ?? [];
  out['scenarios.length'] = scenarios.length;
  scenarios.forEach((s, i) => {
    const p = `scenarios[${i}]`;
    out[`${p}.at`] = s.at;
    out[`${p}.scenario_id`] = s.scenario_id;
    out[`${p}.title`] = s.title;
    out[`${p}.inject.fault`] = s.inject?.fault;
    out[`${p}.inject.intensity`] = s.inject?.intensity;
    out[`${p}.inject.onset_s`] = s.inject?.onset_s;
    out[`${p}.inject.parameters`] = JSON.stringify(s.inject?.parameters ?? {});
    out[`${p}.pass.station`] = s.pass?.station;
    out[`${p}.pass.aos`] = s.pass?.aos;
    out[`${p}.pass.los`] = s.pass?.los;
    out[`${p}.pass.max_elevation_deg`] = s.pass?.max_elevation_deg;
    out[`${p}.fdir_phase`] = s.fdir_phase;
    out[`${p}.time_limit_s`] = s.time_limit_s;
    out[`${p}.success_criteria`] = JSON.stringify(s.success_criteria ?? []);
    out[`${p}.aar_briefing`] = s.aar_briefing ?? false;
  });
  return out;
}

function diffPaths(yamlFlat: Record<string, unknown>, jsonFlat: Record<string, unknown>, jsonLabel: string): string[] {
  const keys = Array.from(new Set([...Object.keys(yamlFlat), ...Object.keys(jsonFlat)])).sort();
  const diffs: string[] = [];
  for (const key of keys) {
    const a = yamlFlat[key];
    const b = jsonFlat[key];
    if (a !== b) {
      diffs.push(`${jsonLabel} :: ${key}: YAML=${JSON.stringify(a)} JSON=${JSON.stringify(b)}`);
    }
  }
  return diffs;
}

describe('A11 MAJOR-1: pslv-c59 YAML ↔ JSON parity gate', () => {
  const yamlText = fs.readFileSync(YAML_PATH, 'utf8');
  const yamlDoc = parseYaml(yamlText) as Record<string, any>;
  const yamlFlat = flattenCampaign(yamlDoc);

  it('the canonical YAML parses with the expected campaign id and 10 scenarios', () => {
    expect(yamlDoc.campaign_id).toBe('pslv-c59-proba3-2026');
    expect(Array.isArray(yamlDoc.scenarios)).toBe(true);
    expect(yamlDoc.scenarios).toHaveLength(10);
  });

  for (const copy of JSON_COPIES) {
    it(`${copy.label} matches campaigns/pslv-c59.yaml field-for-field`, () => {
      const jsonDoc = JSON.parse(fs.readFileSync(copy.file, 'utf8')) as Record<string, any>;
      const jsonFlat = flattenCampaign(jsonDoc);
      const diffs = diffPaths(yamlFlat, jsonFlat, copy.label);
      expect(diffs, `drift between YAML and ${copy.label}:\n${diffs.join('\n')}`).toEqual([]);
    });
  }

  it('the two JSON copies are byte-identical to each other (no copy-vs-copy drift)', () => {
    const [a, b] = JSON_COPIES.map((c) => fs.readFileSync(c.file, 'utf8'));
    expect(a).toBe(b);
  });

  // W59 (ISS-14): the canonical YAML must keep saying what kind of numbers these
  // are. Asserted against the YAML directly (not just via the parity diff) so the
  // gate pins the VALUE, not merely that all three copies agree — a drift that
  // changed all three identically would otherwise pass.
  it('the canonical YAML marks the AAR baseline as a planning estimate', () => {
    expect(yamlDoc.aar_baseline?.basis).toBe('planning_estimate');
    // ...and the figures it qualifies are the ones the code carries.
    expect(yamlDoc.aar_baseline?.expert_time_seconds).toBe(95);
    expect(yamlDoc.aar_baseline?.average_operator_time_seconds).toBe(165);
  });
});
