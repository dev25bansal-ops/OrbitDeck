/**
 * Shared dialog-semantics rollout (bare-overlay audit).
 *
 * This modal is rendered by ModalSlot (registry path), which already wraps
 * it in the shared <Modal> primitive that owns role/aria-modal, focus trap,
 * Escape (ModalLayer) and scroll-lock for the stack. But a standalone render
 * (tests, deep links) had ZERO dialog semantics — a screen reader saw a
 * generic fixed overlay. The overlay root therefore declares its own
 * role="dialog" + aria-modal="true" + aria-labelledby now, riding the host
 * primitive's trap/scroll-lock in production. Wrapping in <Modal> yields
 * nested dialogs (host outer, body inner), not two siblings with one name.
 */
import React, { useId, useState } from 'react';
import {
  BookOpen, ShieldAlert, Users, Database,
  TrendingUp, Award, X
} from 'lucide-react';
// M-11 fix: vault markdown consumed as data via Vite ?raw (was hard-coded copy-paste → drift risk)
// W68: the imports now come from a build-time SNAPSHOT (src/data/vault-snapshot/, refreshed by
// scripts/copy-vault-docs.mjs on prebuild) instead of 5-level `../` escapes into ../../OrbitDeckVault —
// the web package now builds standalone (CI checkouts, Docker) without the vault as a sibling.
// Each document loads lazily on selection (`loadVaultDoc`) rather than bundling all five
// markdown bodies into this modal's chunk upfront — the modal shell stays small and the
// raw text is fetched only for the doc the operator opens.
type VaultDocIdInternal = 'claims' | 'slingshot' | 'india' | 'datasets' | 'evidence';
const vaultDocLoaders: Record<VaultDocIdInternal, () => Promise<{ default: string }>> = {
  claims: () => import('../../data/vault-snapshot/Corrected Claims v2.md?raw'),
  slingshot: () => import('../../data/vault-snapshot/Slingshot Watch.md?raw'),
  india: () => import('../../data/vault-snapshot/Constellation Fleet Specifications.md?raw'),
  datasets: () => import('../../data/vault-snapshot/Data Assets.md?raw'),
  evidence: () => import('../../data/vault-snapshot/Evidence Base.md?raw'),
};
const loadVaultDoc = async (id: VaultDocIdInternal): Promise<string> => (await vaultDocLoaders[id]()).default;

interface VaultViewerModalProps {
  onClose: () => void;
}

/**
 * The five vault documents, and the single source of truth for the `activeDoc` union.
 *
 * W59: the list used to be an inline array of object literals inside JSX, while
 * `activeDoc`'s type was a hand-written string union declared separately at the
 * `useState` call. Nothing connected the two, so adding a sixth document to the list
 * would not have been a type error at the list — only at the render branches below it —
 * and `setActiveDoc(doc.id as any)` silenced exactly that check. The `as any` is the
 * evidence that the two lists were already drifting: it exists to make a wrong id
 * compile. The `VAULT_DOCS` const below is typed `as const` so `VaultDocId` is DERIVED
 * from the list rather than restated, and the click handler no longer needs a cast —
 * a typo in an id is now a compile error instead of a silent no-op that leaves the panel
 * showing the previously-selected document.
 */
const VAULT_DOCS = [
  { id: 'claims', label: 'Corrected Claims (v2.0)', icon: Award, tag: 'CRITICAL' },
  { id: 'slingshot', label: 'Slingshot Watch File', icon: ShieldAlert, tag: 'HIGH THREAT' },
  { id: 'india', label: 'India Market & Constellations', icon: TrendingUp, tag: 'MARKET' },
  { id: 'datasets', label: 'OPSSAT-AD & Telemetry Data', icon: Database, tag: 'VALIDATION' },
  { id: 'evidence', label: 'Human Error Evidence Base', icon: Users, tag: 'ACADEMIC' },
] as const;

/** Derived from the list, so the union can never fall out of step with the documents. */
type VaultDocId = typeof VAULT_DOCS[number]['id'];

export const VaultViewerModal: React.FC<VaultViewerModalProps> = ({ onClose }) => {
  const [activeDoc, setActiveDoc] = useState<VaultDocId>('claims');
  const [rawDocs, setRawDocs] = useState<Partial<Record<VaultDocId, string>>>({});
  const headingId = useId();

  // Load the initially-selected document's raw source on mount; other docs load
  // on selection via selectDoc. Never renders a stale doc's source under a new id.
  React.useEffect(() => {
    let cancelled = false;
    if (rawDocs[activeDoc] === undefined) {
      void loadVaultDoc(activeDoc as VaultDocIdInternal)
        .then((text) => { if (!cancelled) setRawDocs((prev) => (prev[activeDoc] === undefined ? { ...prev, [activeDoc]: text } : prev)); })
        .catch(() => undefined);
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc]);

  const selectDoc = (id: VaultDocId) => {
    setActiveDoc(id);
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-4xl w-full h-[86vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-indigo-100 border border-indigo-300 rounded-xl text-indigo-700 shadow-sm">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 id={headingId} className="text-sm font-bold text-slate-900 flex items-center space-x-2">
                <span>ORBITDECK KNOWLEDGE VAULT</span>
                <span className="bg-indigo-50 text-indigo-800 border border-indigo-300 text-[10px] px-2 py-0.5 rounded-full font-bold">Build-Time Snapshot</span>
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Aug 2026 Global Research Sweep · 33 Agents · ~2,400 Primary Source Fetches
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close OrbitDeck knowledge vault"
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Layout: Sidebar + Document View */}
        <div className="flex-1 flex overflow-hidden">
          {/* Sidebar Navigation */}
          <div className="w-64 bg-slate-50 border-r border-slate-200 p-4 space-y-1.5 overflow-y-auto">
            <span className="text-[10px] font-bold text-slate-500 uppercase px-2 mb-1.5 block">
              Core Intelligence Files
            </span>

            {VAULT_DOCS.map(doc => {
              const Icon = doc.icon;
              const isSelected = activeDoc === doc.id;
              return (
                <button
                  key={doc.id}
                  onClick={() => selectDoc(doc.id)}
                  // W59 (A11Y-5): the five sidebar entries were visually distinguished only by a
                  // background colour, so assistive tech saw five identical controls with no
                  // indication which document was open. `aria-current` states it, and it is what lets
                  // a screen-reader user navigate the list by state rather than by position. Only
                  // the selected entry carries it, so exactly one is current at a time.
                  aria-current={isSelected ? 'true' : undefined}
                  className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between transition shadow-sm ${
                    isSelected
                      ? 'bg-sky-50 text-sky-900 font-bold border border-sky-400'
                      : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
                  }`}
                >
                  <div className="flex items-center space-x-2 truncate">
                    <Icon className="w-3.5 h-3.5 shrink-0 text-sky-700" />
                    <span className="truncate">{doc.label}</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.2 bg-slate-100 border border-slate-300 text-slate-600 rounded">
                    {doc.tag}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Document Content View */}
          <div className="flex-1 p-6 overflow-y-auto text-xs text-slate-700 leading-relaxed bg-white space-y-4">
            {activeDoc === 'claims' && (
              <div className="space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-sky-800">Corrected Concept Note Claims (v2.0)</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">Diligence-safe citations grounded in primary NASA NTRS, ESA, and IN-SPACe data.</p>
                </div>

                <div className="space-y-3.5">
                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <div className="flex items-center justify-between text-amber-800 font-bold mb-1.5">
                      <span>CLAIM 1: Global Market Gap</span>
                      <span className="text-[10px] bg-amber-100 text-amber-900 px-2 py-0.5 rounded-md border border-amber-300">Partially Supported</span>
                    </div>
                    <p className="text-slate-700">
                      <strong>Defensible Wording:</strong> No commercially available, browser-based 3D-interactive platform for rehearsing spacecraft FDIR is visibly marketed to private satellite operators. Adjacent capabilities exist (Slingshot DST, GMV, CGI, Nominal Systems), creating a first-mover window.
                    </p>
                  </div>

                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <div className="flex items-center justify-between text-emerald-800 font-bold mb-1.5">
                      <span>CLAIM 2: Operator Error Rate (38%)</span>
                      <span className="text-[10px] bg-emerald-100 text-emerald-900 px-2 py-0.5 rounded-md border border-emerald-300">Verified & Sourced</span>
                    </div>
                    <p className="text-slate-700">
                      In the largest published NASA review, operations error accounted for <strong>38% of 1,580 Incident Surprise Anomaly (ISA) reports</strong> across JPL Voyager/Magellan missions (Bruno, Welz, Barnes &amp; Sherif, SOAR 1992 proceedings, published Feb 1993; NASA NTRS 19940007062).
                    </p>
                  </div>

                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <div className="flex items-center justify-between text-sky-800 font-bold mb-1.5">
                      <span>CLAIM 4: Indian Space Economy & Operations Cost</span>
                      <span className="text-[10px] bg-sky-100 text-sky-900 px-2 py-0.5 rounded-md border border-sky-300">Grounded Arithmetic</span>
                    </div>
                    <p className="text-slate-700">
                      ISRO fleet target is 200+ satellites; IN-SPACe has granted 113 authorizations. True 24/7 coverage requires ~15-20 FTEs per active console line. Reconciled band (2026-09-21): ₹2–5 crore/year per ops line — bottom-up arithmetic only (15–20 FTEs × ₹8–25 lakh/FTE, PayScale avg ₹7.1L base); no published per-satellite benchmark exists.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {activeDoc === 'slingshot' && (
              <div className="space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-rose-700">Slingshot Aerospace — Critical Competitor Watch</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">High-threat adjacent vendor in US defense space operations.</p>
                </div>

                <div className="space-y-3.5">
                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <span className="font-bold text-slate-900 block mb-1.5">Key Contracts & Momentum</span>
                    <ul className="list-disc list-inside space-y-1 text-slate-600">
                      <li>$27M USSF AI warfare training environment (Jan 2026)</li>
                      <li>$69.2M / 4.5-year SBIR Phase III award for MENTAT (AI mission rehearsal, Jul 2026)</li>
                      <li>Digital Space Twin (DST) browser SaaS platform with 3D orbital visualization</li>
                    </ul>
                  </div>

                  <div className="p-4 bg-emerald-50 rounded-xl border border-emerald-300 shadow-sm">
                    <span className="font-bold text-emerald-900 block mb-1.5">OrbitDeck Differentiation Moat</span>
                    <p className="text-emerald-950">
                      Slingshot focuses on orbital warfare and space domain awareness (SDA) for military clients. <strong>Zero FDIR or spacecraft subsystem anomaly rehearsal modules exist on their site</strong>. OrbitDeck owns the commercial subsystem flight simulator category.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {activeDoc === 'india' && (
              <div className="space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-emerald-800">Indian Private Satellite Ecosystem (Aug 2026)</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">Verified constellation status and anchor customer target list.</p>
                </div>

                <div className="space-y-2.5">
                  {[
                    // Reconciled 2026-10-11 to Constellation Fleet Specifications.md
                    // (the source shipped below this card): Firefly-01 (Shakuntala) is
                    // End-of-Life as of 2026-09-21 and Drishti-01 lost contact
                    // 2026-07-07, recovery unlikely. The previous flat "flying in
                    // orbit" / "launched May 3 2026" statuses contradicted the source
                    // on the same panel — on the customer-pipeline surface.
                    { name: 'Pixxel Space', status: '6 commercial Fireflies launched; Firefly-01 (Shakuntala) End-of-Life as of 2026-09-21, remainder in orbit; ~24 planned. IN-SPACe EO PPP lead.', priority: 'Anchor Target #1' },
                    { name: 'GalaxEye Space', status: 'Mission Drishti-01 launched May 3 2026 (OptoSAR hybrid imaging, heaviest private sat); Lost Contact 2026-07-07, recovery unlikely — replacements being built.', priority: 'Anchor Target #2' },
                    { name: 'Digantara', status: 'SCOT flying since Jan 2025 (commercial space-based SSA). Lower telemetry friction.', priority: 'Anchor Target #3' },
                    { name: 'Dhruva Space', status: 'Full-stack platform: P-DoT, P-30 (TRL9), and ground station network in Hyderabad.', priority: 'Customer Target' },
                  ].map((cust) => (
                    <div key={cust.name} className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between shadow-sm">
                      <div>
                        <span className="font-bold text-slate-900">{cust.name}</span>
                        <p className="text-[11px] text-slate-500 mt-0.5">{cust.status}</p>
                      </div>
                      <span className="text-[10px] px-2.5 py-1 bg-sky-50 text-sky-800 border border-sky-300 font-bold rounded-md">
                        {cust.priority}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeDoc === 'datasets' && (
              <div className="space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-sky-800">Open Data Validation Corpus</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">Public ground-truth datasets used to validate the Simulink twin engine.</p>
                </div>

                <div className="space-y-2.5">
                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <span className="font-bold text-emerald-800 block mb-1">ESA OPSSAT-AD Benchmark</span>
                    <p className="text-slate-700 text-[11px]">
                      Zenodo DOI 10.5281/zenodo.12588358 (concept DOI; CC-BY-4.0, 12,314 downloads per the 2026-10-16 record fetch). Real on-orbit telemetry with verified anomaly annotations from ESA OPS-SAT CubeSat.
                    </p>
                  </div>

                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <span className="font-bold text-slate-900 block mb-1">NASA SMAP & MSL Telemanom</span>
                    <p className="text-slate-700 text-[11px]">
                      Hundman et al. (KDD 2018). Anomaly-labeled spacecraft telemetry across power, thermal, and attitude subsystems.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {activeDoc === 'evidence' && (
              <div className="space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-amber-800">Human Factors & Spaceflight Training Evidence</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">Academic literature supporting simulator-based operator qualification.</p>
                </div>

                <div className="space-y-2.5">
                  <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 shadow-sm">
                    <span className="font-bold text-slate-900 block mb-1">NASA ISS Flight Controller SFRM Program</span>
                    <p className="text-slate-700 text-[11px]">
                      NASA NTRS 20100035175 & 20080046153: Documents an 18-month training flow to certify flight controllers in Space Flight Resource Management (SFRM) under off-nominal failure injections.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* M-11 fix: vault source markdown rendered via ?raw import — the card
                above and this source can be compared on one panel. W68: the text is
                a BUILD-TIME SNAPSHOT (src/data/vault-snapshot/, refreshed by
                scripts/copy-vault-docs.mjs on prebuild); nothing syncs at runtime,
                so the label says snapshot rather than implying a live Obsidian link. */}
            <details className="mt-6 border border-slate-200 rounded-lg overflow-hidden">
              <summary className="cursor-pointer px-3 py-2 bg-slate-50 text-[10px] font-bold text-slate-600 hover:bg-slate-100">
                Source Markdown (build-time snapshot — {activeDoc} • M-11 ?raw import, refreshed at prebuild)
              </summary>
              <pre className="p-3 bg-slate-900 text-emerald-300 font-mono text-[10px] overflow-auto max-h-64 whitespace-pre-wrap break-words">
                {rawDocs[activeDoc] ?? `Loading ${activeDoc} source…`}
              </pre>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
};
