---
tags: [competitor, matrix]
updated: 2026-08-26
---

# Global Competitor Matrix (Aug 2026)

Condensed from [[Global Landscape Report]] §2. Threat = to the C1 narrow claim.

| Vendor | Product | Rehearsal capability | Delivery | Region | Threat |
|---|---|---|---|---|---|
| **Slingshot Aerospace** | Digital Space Twin + Agatha + MENTAT/TALOS | 3D orbital viz, anomaly detection, maneuver replay; $27M+$69.2M USSF training env. **Zero FDIR/fault-response training confirmed** | Browser SaaS | US | 🔴 **HIGH** — see [[Slingshot Watch]] |
| **Nominal Systems** | Cloud spacecraft simulation ("digital twin") | Engineering sim for design/test; Seraphim-backed; sites unreachable at scan time (TLS) | Cloud | AU/UK | 🔴 **HIGH (watch)** — missed by v1 note entirely |
| **GMV** | HiFly (~40% of telecom launches), SimCraft, Columbus Desktop Trainer, orbitSIM, OST Suite, ESOC SIMULUS trainers | Bespoke operator trainers for institutional programs; validates software, not humans-against-faults commercially | Desktop/server | Spain/EU | 🟡 MEDIUM — all ingredients internal, could productize |
| **CGI** | Operational satellite simulators | "Faithfully reproduce satellite behavior in digital 3D environment" — bespoke deliverables | Custom services | CA/EU | 🟡 MEDIUM |
| **Kratos** | quantumCMD (web HTML5), EPOCH IPS (Triggers = automated FDIR logic), OpenSpace; bought Orbit Technologies $356.3M | Web-native C2, no training/3D modules | Web+Windows | US | 🟢 LOW-MED |
| **Saber Astronautics** | SBMS (3,000+ users), Commander (rel. Jul 2026), RSOC outsourced ops | Only APAC marketing overlap: "procedure rehearsal"/"operator readiness" = pre-flight testing language; no training courses on 64-page sitemap | Desktop+services | AU/US | 🟢 LOW-MED |
| **Kayhan Space** | Satcat / Orbit Designer | Browser 3D trajectory/conjunction tools; Pro from $1,900/mo; no FDIR | Browser SaaS | US | 🟢 LOW-MED — UX/pricing benchmark |
| **OpenC3 COSMOS** | Enterprise/Core ground software | Paid training classes ($6.5k remote/$10k onsite); no rehearsal; Core free OSS | Server+OSS | US | 🟢 LOW — price ceiling + free substitute |
| **Quindar** | Ops automation platform | $18M raise Nov 2025; automation-first = partial substitute for training spend | SaaS | US | 🟢 LOW-MED entrant risk |
| **Reliant Space** | Mission-ops support services | Flew Firefly Blue Ghost ops (Mar 2025); natural training-services entrant; product scope unverified | Services | US | 🟢 LOW-MED entrant risk |
| **Satrec Initiative** | Satellite Technology Training + MCS suite | Instructor-led courses, OJT transfer, LEOP support; "Satellite Simulator" is an MCS feature only | Courses/services | Korea | 🟢 LOW-MED — training-as-service precedent |
| **Antaris** | TrueTwin™ | Pre-launch virtualization "fly your mission" — engineering rehearsal, not live-operator FDR training | Cloud | US | 🟢 LOW-MED |

## The defensible gap statement

> No commercially available, browser-based 3D-interactive platform for rehearsing spacecraft FDIR / fault-response procedures is visibly marketed to private satellite operators.

Adjacent-but-not-competing pattern across ALL rows above:
1. **Engineering sims** (Nominal, Antaris, GMV SimCraft) rehearse *software*, not operators
2. **Bespoke trainers** (GMV Columbus, CGI) are one-off institutional deliverables
3. **Military rehearsal** (Slingshot MENTAT, NITE-STAR primes) targets wargaming buyers
4. **Training-as-courses** (Satrec, OpenC3 classes) teaches concepts, not console reflexes
5. **Ops automation** (Quindar, Kratos Triggers) reduces the need for training rather than selling it

## Also verified missing (from XR audit)
NASA JSC VR Lab (astronaut EVA, internal) · ESA ESEC/Galaxia · NASTAR Center · DiSTI · PaleBlue · S.T.A.R.S. VR · ESA Nebula VMCR — all astronaut/aircrew-facing or defense C2; none target satellite ground-ops FDIR commercially.
