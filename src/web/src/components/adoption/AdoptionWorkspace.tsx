/**
 * AdoptionWorkspace — the "Adopt" view: how a university lab or a small-sat
 * mission team uses OrbitDeck with THEIR spacecraft.
 *
 * Routing note: the app has no router. A view is a member of the `viewMode`
 * union in App.tsx, so this renders when viewMode === 'adopt' (deep link
 * ?view=adopt, and ?view=adopt&section=<slug> opens a section directly — the
 * same deep-link contract ENH-02 established for groundtrack/mcc/wall).
 *
 * Layout mirrors MccWorkspace's shape (left rail, scrolling body, right rail)
 * so the adoption surface feels like the same product rather than a bolted-on
 * brochure. All copy comes from build-time markdown in ./content, so a
 * correction is a content edit, never a JSX edit.
 */
import React, { Suspense, useMemo, useState } from 'react';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import {
  ADOPTION_AUDIENCES,
  ADOPTION_GROUPS,
  ADOPTION_SECTIONS,
  adoptionPathFor,
  type AdoptionAudience,
  type AdoptionSection,
} from '../../data/adoption/adoptionRegistry';
import { Markdown } from './markdown';
import { GraduationCap, Rocket, ExternalLink, ChevronRight, ShieldAlert, ClipboardCheck } from 'lucide-react';
import { openModalId } from '../../state/modalStore';

/** Lazily reachable bodies — kept out of the entry chunk like every other view. */
const AdoptionBody = React.lazy(async () => {
  const mod = await import('./adoptionContent');
  return {
    default: ({ slug, onNavigateSection }: { slug: string; onNavigateSection: (slug: string) => void }) => {
      const source = mod.getAdoptionMarkdown(slug);
      // N2: in-guide cross-section links (`[x](lab-deployment)`) move the
      // active section in place through the same selectSlug the rail uses.
      return <Markdown source={source} onNavigateSection={onNavigateSection} />;
    },
  };
});

const LimitsBody = React.lazy(async () => {
  const mod = await import('./adoptionContent');
  return {
    default: ({ onNavigateSection }: { onNavigateSection: (slug: string) => void }) => (
      <Markdown source={mod.getAdoptionMarkdown('__limits__')} onNavigateSection={onNavigateSection} />
    ),
  };
});

const AudienceIcon: React.FC<{ audience: AdoptionAudience; className?: string }> = ({ audience, className }) => {
  if (audience === 'universities') return <GraduationCap className={className} />;
  if (audience === 'teams') return <Rocket className={className} />;
  return <ShieldAlert className={className} />;
};

/** Resolve the initial slug from the URL once, so a deep link survives a reload. */
function initialSlug(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get('section');
    if (wanted && ADOPTION_SECTIONS.some((s) => s.slug === wanted)) return wanted;
  } catch {
    /* jsdom / private mode */
  }
  return ADOPTION_SECTIONS[0]?.slug ?? '';
}

export const AdoptionWorkspace: React.FC = () => {
  const [audience, setAudience] = useState<AdoptionAudience>('universities');
  const [activeSlug, setActiveSlug] = useState<string>(initialSlug);
  const [showLimits, setShowLimits] = useState(false);

  const path = useMemo(() => adoptionPathFor(audience === 'both' ? 'universities' : audience), [audience]);
  const active: AdoptionSection | undefined = useMemo(
    () => ADOPTION_SECTIONS.find((s) => s.slug === activeSlug),
    [activeSlug],
  );

  // A `?section=` change made while the app is already mounted (a link copied
  // from another seat, or a same-origin pushState) must move the view, not
  // leave it on a stale section. popstate covers back/forward; the hashchange
  // listener is a no-op safety net for browsers that fire it on the same URL.
  React.useEffect(() => {
    const sync = () => {
      try {
        const wanted = new URLSearchParams(window.location.search).get('section');
        if (!wanted) return;
        if (wanted === '__limits__') {
          setShowLimits(true);
          return;
        }
        if (ADOPTION_SECTIONS.some((s) => s.slug === wanted)) {
          setShowLimits(false);
          setActiveSlug(wanted);
        }
      } catch {
        /* best-effort */
      }
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  // Keep the deep link in step with the live selection (ENH-02's contract):
  // replaceState, never a navigation, so the back button is untouched.
  const selectSlug = (slug: string) => {
    setActiveSlug(slug);
    setShowLimits(false);
    try {
      const params = new URLSearchParams(window.location.search);
      params.set('view', 'adopt');
      params.set('section', slug);
      window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    } catch {
      /* best-effort */
    }
  };

  const openLimits = () => {
    setShowLimits(true);
    try {
      const params = new URLSearchParams(window.location.search);
      params.set('view', 'adopt');
      params.set('section', '__limits__');
      window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    } catch {
      /* best-effort */
    }
  };

  return (
    <main className="flex-1 min-h-0 flex flex-col bg-mcc-void" id="main-content">
      {/* ── audience switch ────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-mcc-line bg-mcc-panel">
        <div className="flex items-center space-x-2">
          <span className="text-[12px] leading-tight uppercase tracking-wider text-mcc-dim font-bold">Adopt OrbitDeck</span>
          <div className="flex bg-mcc-void rounded-lg p-0.5 border border-mcc-line">
            {ADOPTION_AUDIENCES.map((a) => (
              <button
                key={a.id}
                onClick={() => setAudience(a.id)}
                aria-pressed={audience === a.id}
                className={`px-2.5 py-0.5 rounded-md text-[12px] leading-tight font-mono flex items-center space-x-1 transition ${
                  audience === a.id
                    ? 'bg-mcc-accent text-mcc-void font-bold shadow-sm'
                    : 'text-mcc-dim hover:text-mcc-text'
                }`}
              >
                <AudienceIcon audience={a.id} className="w-3 h-3" />
                <span>{a.id === 'universities' ? 'University' : 'Mission team'}</span>
              </button>
            ))}
          </div>
        </div>
        {/* The FMECA intake needs a permanent home. It is reached from the
            cold-entry banner, but that banner persists dismissal — so without
            this button a visitor who dismissed the banner (or who came straight
            to ?view=adopt from a shared link) could never reach the product's
            strongest first-contact asset again. It sits beside the limits
            register because both are honesty surfaces: one lists what the
            product does not do, the other maps YOUR failure modes onto what it
            does. Deliberately not in the header nav strip — this is an
            evaluation surface, not a tool an operator needs mid-flight. */}
        <button
          onClick={() => openModalId('fmeca')}
          className="flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[12px] leading-tight font-bold bg-mcc-accent/15 border border-mcc-accent/50 text-mcc-info hover:bg-mcc-accent/25 transition"
        >
          <ClipboardCheck className="w-3.5 h-3.5" />
          <span>Map your FMECA</span>
        </button>
        <button
          onClick={openLimits}
          className="flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[12px] leading-tight font-bold bg-mcc-caution/15 border border-mcc-caution/50 text-amber-300 hover:bg-mcc-caution/25 transition"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Limits register</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* ── left rail: the path ─────────────────────────────────────── */}
        <nav
          aria-label="Adoption guide sections"
          className="w-full md:w-72 shrink-0 border-b md:border-b-0 md:border-r border-mcc-line bg-mcc-panel/50 overflow-y-auto p-3 space-y-4 max-h-40 md:max-h-none"
        >
          {ADOPTION_GROUPS.map((group) => {
            const items = path.filter((s) => s.group === group.id);
            if (items.length === 0) return null;
            return (
              <div key={group.id} className="space-y-1">
                <div className="px-2 text-[12px] leading-tight uppercase tracking-wider font-bold text-mcc-dim">
                  {group.title}
                </div>
                <p className="px-2 text-[12px] leading-tight text-mcc-dim leading-snug">{group.blurb}</p>
                {items.map((s) => {
                  const isActive = !showLimits && s.slug === activeSlug;
                  return (
                    <button
                      key={s.slug}
                      onClick={() => selectSlug(s.slug)}
                      aria-current={isActive ? 'true' : undefined}
                      className={`w-full text-left px-2 py-1.5 rounded-md flex items-start space-x-1.5 transition ${
                        isActive
                          ? 'bg-mcc-accent/20 border border-mcc-accent text-mcc-text font-bold'
                          : 'text-mcc-dim hover:bg-mcc-panel2 border border-transparent'
                      }`}
                    >
                      <ChevronRight className={`w-3 h-3 mt-0.5 shrink-0 ${isActive ? 'text-mcc-accent' : 'text-mcc-dim'}`} />
                      <span className="text-[12px] leading-tight leading-snug">{s.title}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* ── body ────────────────────────────────────────────────────── */}
        <section className="flex-1 min-w-0 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-6 min-w-0">
            <div className="max-w-prose mx-auto">
              {!showLimits && active && (
                <>
                  <header className="mb-4 pb-3 border-b border-mcc-line">
                    <div className="flex items-center space-x-2 text-[12px] leading-tight uppercase tracking-wider text-mcc-dim font-bold">
                      <AudienceIcon audience={active.audience} className="w-3.5 h-3.5 text-mcc-accent" />
                      <span>{ADOPTION_GROUPS.find((g) => g.id === active.group)?.title ?? active.group}</span>
                    </div>
                    <h1 className="font-display text-xl font-bold text-mcc-text mt-1">{active.title}</h1>
                    <p className="text-xs text-mcc-dim mt-1">{active.summary}</p>
                  </header>
    <footer className="sr-only">Adoption guide</footer>
                  <RouteErrorBoundary routeName={`/adopt/${active.slug}`}>
                    <Suspense fallback={<div className="text-xs text-mcc-info animate-pulse">Loading section…</div>}>
                      <AdoptionBody slug={active.slug} onNavigateSection={selectSlug} />
                    </Suspense>
                  </RouteErrorBoundary>
                </>
              )}

              {!showLimits && !active && (
                <div className="text-xs text-mcc-dim">
                  <p className="mb-2 font-bold text-mcc-text">No adoption sections are installed in this build.</p>
                  <p>
                    The registry at <code className="text-mcc-info">src/web/src/data/adoption/adoptionRegistry.ts</code> is
                    empty. Run <code className="text-mcc-info">npm run adoption:build</code> in{' '}
                    <code className="text-mcc-info">src/web</code> to compile the section content, then rebuild.
                  </p>
                </div>
              )}

              {showLimits && (
                <RouteErrorBoundary routeName="/adopt/limits">
                  <Suspense fallback={<div className="text-xs text-mcc-info animate-pulse">Loading limits register…</div>}>
                    <LimitsBody onNavigateSection={selectSlug} />
                  </Suspense>
                </RouteErrorBoundary>
              )}
            </div>
          </div>
        </section>

        {/* ── right rail: what you get, and the evidence ──────────────── */}
        <aside
          aria-label="Section evidence"
          className="w-full md:w-64 shrink-0 border-t md:border-t-0 md:border-l border-mcc-line bg-mcc-panel/50 overflow-y-auto p-3 space-y-4 max-h-40 md:max-h-none"
        >
          <div>
            <div className="text-[12px] leading-tight uppercase tracking-wider font-bold text-mcc-dim mb-1">
              Who this site is for            </div>
            <p className="text-[10.5px] text-mcc-dim leading-snug">
              {ADOPTION_AUDIENCES.find((a) => a.id === audience)?.blurb}
            </p>
          </div>

          {!showLimits && active && (
            <div>
              <div className="text-[12px] leading-tight uppercase tracking-wider font-bold text-mcc-dim mb-1">
                Grounded in
              </div>
              <ul className="space-y-1">
                {active.evidence.map((e) => (
                  <li key={e} className="text-[12px] leading-tight font-mono text-mcc-info break-all leading-snug">
                    {e}
                  </li>
                ))}
              </ul>
              <p className="text-[12px] leading-tight text-mcc-dim mt-2 leading-snug">
                If a claim on this page is not backed by one of these files, it is a bug — please report it.
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-mcc-line">
            <div className="text-[12px] leading-tight uppercase tracking-wider font-bold text-mcc-dim mb-1">Repository</div>
            <p className="text-[10.5px] text-mcc-dim leading-snug">
              OrbitDeck is MIT-licensed. The licence grants the software rights; an account tier is about durable
              identity, an organisation roster and retained records, not about permission to run it.
            </p>
            <a
              href="https://github.com/dev25bansal-ops/OrbitDeck"
              target="_blank"
              rel="noreferrer noopener"
              className="mt-1 inline-flex items-center space-x-1 text-[10.5px] text-mcc-info hover:text-mcc-text"
            >
              <ExternalLink className="w-3 h-3" />
              <span>View source</span>
            </a>
          </div>

          {/* India-specific credibility, grounded in shipped data rather than a
              marketing claim. `startup-strategy.md` §7 leans go-to-market on
              IN-SPACe/ISTRAC adjacency; the console backs that up by shipping
              real Indian operators as spacecraft models and the real ISTRAC
              network as ground stations. A visitor cannot see that from the
              guide, so it is stated here with the files that prove it — and
              nothing beyond what those files contain. */}
          <div className="pt-2 border-t border-mcc-line">
            <div className="text-[12px] leading-tight uppercase tracking-wider font-bold text-mcc-dim mb-1">
              Built around Indian operations
            </div>
            <p className="text-[10.5px] text-mcc-dim leading-snug">
              The console ships Indian spacecraft as selectable models (Pixxel
              Firefly-01/02, GalaxEye Drishti-01, Dhruva P-30, ISRO IMS-1) and the
              real ISTRAC ground network as its station list, so a team rehearses
              against the operators and passes it actually flies.
            </p>
            <ul className="mt-1 space-y-1">
              <li className="text-[10.5px] font-mono text-mcc-info break-all leading-snug">
                src/web/src/sim/spacecraftModels.ts
              </li>
              <li className="text-[10.5px] font-mono text-mcc-info break-all leading-snug">
                src/web/src/data/groundStations.ts
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </main>
  );
};

export default AdoptionWorkspace;