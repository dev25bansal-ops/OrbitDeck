/**
 * AdoptionWorkspace — the "Adopt" view: how a university lab or a small-sat
 * mission team uses OrbitDeck with THEIR spacecraft.
 *
 * Routing note: the app has no router. A view is a member of the `viewMode`
 * union in App.tsx, so this renders when viewMode === 'adopt' (deep link
 * ?view=adopt, and ?view=adopt&section=<slug> opens a section directly — the
 * same deep-link contract ENH-02 established for groundtrack/mcc/wall).
 *
 * The guide keeps its navigation, reading column and evidence in one scrolling
 * document. Section bodies come from build-time markdown.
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
import { GraduationCap, Rocket, ExternalLink, ChevronRight, ChevronLeft, ChevronDown, ShieldAlert, ClipboardCheck } from 'lucide-react';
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

/** Human label for a repo-relative evidence path (e.g. spacecraftModels.ts → "Spacecraft models"). */
function evidenceLabel(path: string): string {
  const base = path.split('/').pop() ?? path;
  const known: Record<string, string> = {
    'spacecraftModels.ts': 'Spacecraft models',
    'physicsEngine.ts': 'Physics engine',
    'groundStations.ts': 'Ground stations',
    'scenarioLibrary.ts': 'Scenario library',
    'faultNames.ts': 'Fault models',
    'scenarioSchema.ts': 'Scenario schema',
    'commercial.ts': 'Plans and licensing',
    'loader.ts': 'Scenario loader',
    'faultRouting.ts': 'Fault routing',
    'scoring.ts': 'Scoring',
    'campaignOrchestrator.ts': 'Campaign runner',
    'passLut.ts': 'Pass planner',
    'telemetryRingBuffer.ts': 'Telemetry buffer',
    'server.ts': 'Server',
    'auth.ts': 'Authentication',
    'roomEvents.ts': 'Room sessions',
    'channels.ts': 'Telemetry channels',
    'channelCatalog.ts': 'Channel catalogue',
    'spacecraftProfile.ts': 'Spacecraft profiles',
    'mlAnomalyDetectorService.ts': 'Anomaly detector',
    'commandVocabulary.ts': 'Command vocabulary',
    'README.md': 'Project overview',
    'LICENSE': 'Licence',
    'docker-compose.yml': 'Deployment',
    'Dockerfile': 'Container build',
    'CONTRIBUTING.md': 'Contributing guide',
  };
  if (known[base]) return known[base];
  const dir = path.split('/').slice(0, -1).join(' / ');
  const stem = base.replace(/\.(ts|tsx|js|jsx|md|json|ya?ml|yml)$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  return dir ? `${stem || base} (${dir})` : stem || base;
}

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

function requestedSlug(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('section');
  } catch {
    return null;
  }
}

/**
 * Short rail labels. The registry is generated from manifest.json
 * (scripts/build-adoption.mjs), so a `navLabel` field cannot be added to the
 * generated entries from here; this overlay maps the long titles to the short
 * names the rail and the prev/next footer show. Entries not listed fall back
 * to their full `title` (the article heading always shows the full title).
 */
export const NAV_LABELS: Readonly<Record<string, string>> = {
  'why-adopt': 'Why rehearse?',
  'curriculum-integration': 'Curriculum integration',
  'course-labs': 'Course labs',
  'capstone-cubesat': 'Capstone CubeSat',
  'thesis-research': 'Thesis & research',
  'instructor-authoring': 'Instructor authoring',
  'assessment-grading': 'Assessment & grading',
  'multiseat-classroom': 'Multi-seat classroom',
  'accessibility-classroom': 'Accessibility & lab hardware',
  'student-data-privacy': 'Student data & privacy',
  'licensing-costs': 'Licensing & cost',
  'lab-deployment': 'Lab deployment',
  'workstation-classroom': 'No-server classroom',
  'security-procurement': 'Security review',
  'team-adoption-roadmap': '90-day adoption plan',
  'connect-your-telemetry': 'Map your telemetry',
  'fault-taxonomy-mapping': 'Map your FDIR',
  'fmeca-to-scenario': 'FMECA → scenario',
  'ccsds-integration': 'CCSDS downlink',
  'ml-on-your-telemetry': 'Anomaly detectors',
  'leop-campaign-rehearsal': 'LEOP rehearsal',
  'aar-post-anomaly': 'Post-anomaly review',
  'counterfactual-mishap': 'Counterfactual debrief',
  'mission-theater-audit': 'Mission Theater audit',
  'federated-across-teams': 'Federated detection',
  'orbit-groundstation-config': 'Orbit & ground stations',
  'digital-twin-library': 'C++ twin library',
  'integration-with-existing-mcs': 'Next to your MCS',
};

/** Short label for the rail and prev/next footer; full title when none is listed. */
export function sectionNavLabel(section: AdoptionSection): string {
  return NAV_LABELS[section.slug] ?? section.title;
}

export const AdoptionWorkspace: React.FC = () => {
  const [audience, setAudience] = useState<AdoptionAudience>('universities');
  const [activeSlug, setActiveSlug] = useState<string>(initialSlug);
  const [showLimits, setShowLimits] = useState(false);
  const [sectionNotFound, setSectionNotFound] = useState<string | null>(null);
  const [lastSectionSlug, setLastSectionSlug] = useState<string>(initialSlug);
  const articleRef = React.useRef<HTMLElement>(null);

  const path = useMemo(() => adoptionPathFor(audience === 'both' ? 'universities' : audience), [audience]);
  const active: AdoptionSection | undefined = useMemo(
    () => ADOPTION_SECTIONS.find((s) => s.slug === activeSlug),
    [activeSlug],
  );
  const firstSection = path[0];

  // Collapsible rail groups. Every group starts closed except the one holding
  // the section open on arrival; opening a section (rail click, deep link,
  // audience switch, prev/next footer) always opens its group — see the effect
  // below. A group the visitor closes by hand stays closed while it holds the
  // active section, until they reopen it or navigate elsewhere.
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(() => {
    const arrivedGroup = ADOPTION_SECTIONS.find((s) => s.slug === initialSlug())?.group;
    return new Set(ADOPTION_GROUPS.map((g) => g.id).filter((id) => id !== arrivedGroup));
  });
  const toggleGroup = (groupId: string) =>
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  const isGroupOpen = (groupId: string) => !closedGroups.has(groupId);

  // The section the reader is looking at, for rail highlighting + wayfinding:
  // the limits register and the not-found pane keep the last real section
  // highlighted, exactly as the rail always has.
  const displaySlug = showLimits || sectionNotFound ? lastSectionSlug : activeSlug;
  const displayIndex = path.findIndex((s) => s.slug === displaySlug);
  const displaySection = displayIndex >= 0 ? path[displayIndex] : undefined;
  const activeGroupId = displaySection?.group;

  // Navigating into a section opens its rail group (deep links, audience
  // switches and the popstate sync all land here through activeSlug).
  React.useEffect(() => {
    if (!activeGroupId) return;
    setClosedGroups((prev) => {
      if (!prev.has(activeGroupId)) return prev;
      const next = new Set(prev);
      next.delete(activeGroupId);
      return next;
    });
  }, [activeGroupId]);

  // Prev/next wayfinding follows the audience path — the registry `order`
  // the reader walks the guide in — so the neighbours are always sections
  // the current audience path actually contains.
  const prevSection = displayIndex > 0 ? path[displayIndex - 1] : undefined;
  const nextSection =
    displayIndex >= 0 && displayIndex < path.length - 1 ? path[displayIndex + 1] : undefined;
  const railBaseId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const selectSlug = (slug: string) => {
    if (!ADOPTION_SECTIONS.some((s) => s.slug === slug)) {
      setSectionNotFound(slug);
      if (import.meta.env.DEV) console.warn(`[AdoptionWorkspace] unknown section slug: ${slug}`);
      return;
    }
    setSectionNotFound(null);
    setActiveSlug(slug);
    setLastSectionSlug(slug);
    setShowLimits(false);
    revealArticle();
    try {
      const params = new URLSearchParams(window.location.search);
      params.set('view', 'adopt');
      params.set('section', slug);
      window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    } catch {
      /* best-effort */
    }
  };

  const changeAudience = (next: AdoptionAudience) => {
    setAudience(next);
    const nextPath = adoptionPathFor(next === 'both' ? 'universities' : next);
    const fromUrl = requestedSlug();
    const target =
      (fromUrl && nextPath.some((s) => s.slug === fromUrl) ? fromUrl : undefined) ??
      (nextPath.some((s) => s.slug === activeSlug) ? activeSlug : undefined) ??
      nextPath[0]?.slug;
    if (target && target !== activeSlug) selectSlug(target);
    else setSectionNotFound(null);
  };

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
          setSectionNotFound(null);
          setShowLimits(true);
          return;
        }
        if (ADOPTION_SECTIONS.some((s) => s.slug === wanted)) {
          setSectionNotFound(null);
          setShowLimits(false);
          setActiveSlug(wanted);
          setLastSectionSlug(wanted);
        } else {
          setSectionNotFound(wanted);
          if (import.meta.env.DEV) console.warn(`[AdoptionWorkspace] unknown section slug: ${wanted}`);
        }
      } catch {
        /* best-effort */
      }
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const revealArticle = () => {
    articleRef.current?.focus({ preventScroll: true });
    articleRef.current?.scrollIntoView?.({ block: 'start' });
  };

  const openLimits = () => {
    setSectionNotFound(null);
    setShowLimits(true);
    revealArticle();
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
    <main className="od-public min-h-0 min-w-0 flex-1 overflow-y-auto bg-brief-paper text-brief-ink [color-scheme:light]" id="main-content">
      <div className="border-b border-brief-line bg-brief-sheet">
        <div className="mx-auto flex max-w-[92rem] flex-wrap items-end justify-between gap-5 px-4 py-6 sm:px-8 lg:py-8">
          <div className="max-w-xl">
            <p className="font-display text-3xl font-semibold tracking-tight">Adopt OrbitDeck</p>
            <p className="mt-1.5 text-base leading-relaxed text-brief-muted">
              A practical guide to evaluating, deploying and rehearsing with OrbitDeck.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" onClick={openLimits} aria-current={showLimits ? 'true' : undefined} className="od-public-button">
              <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
              Limits register
            </button>
            <button type="button" onClick={() => openModalId('fmeca')} className="od-public-button od-public-primary">
              <ClipboardCheck className="size-4 shrink-0" aria-hidden="true" />
              Map your FMECA
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-[92rem] gap-6 px-4 py-6 sm:px-8 lg:grid-cols-[16rem_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[16rem_minmax(0,1fr)_14rem]">
        <nav
          aria-label="Adoption guide sections"
          className="min-w-0 rounded-lg border border-brief-line bg-brief-sheet lg:sticky lg:top-4"
        >
          <div className="border-b border-brief-line p-4">
            <h2 className="mb-3 text-base font-semibold">Guide sections</h2>
            <div role="group" aria-label="Reading audience" className="flex flex-wrap gap-1 rounded-md bg-brief-tint p-1">
              {ADOPTION_AUDIENCES.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => changeAudience(a.id)}
                  aria-pressed={audience === a.id}
                  className={`flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-sm leading-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark ${
                    audience === a.id
                      ? 'border-brief-line bg-brief-sheet font-semibold text-brief-mark'
                      : 'border-transparent text-brief-muted hover:bg-brief-sheet hover:text-brief-ink'
                  }`}
                >
                  <AudienceIcon audience={a.id} className="size-4 shrink-0" />
                  <span>{a.id === 'universities' ? 'University' : 'Mission team'}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-brief-line px-4 lg:max-h-[clamp(12rem,calc(100dvh-16rem),46rem)]">
            {ADOPTION_GROUPS.map((group) => {
              const items = path.filter((s) => s.group === group.id);
              if (items.length === 0) return null;
              const open = isGroupOpen(group.id);
              const panelId = `${railBaseId}-group-${group.id}`;
              return (
                <div key={group.id} className="py-4">
                  <h3>
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.id)}
                      aria-expanded={open}
                      aria-controls={panelId}
                      className="flex min-h-8 w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brief-mark"
                    >
                      <ChevronDown
                        className={`size-4 shrink-0 transition-transform ${open ? '' : '-rotate-90'}`}
                        aria-hidden="true"
                      />
                      {group.title}
                    </button>
                  </h3>
                  {open && (
                    <div id={panelId}>
                      <p className="mb-2 mt-1 text-sm leading-snug text-brief-muted">{group.blurb}</p>
                      <ul className="space-y-0.5">
                        {items.map((s) => {
                          const isActive = s.slug === displaySlug;
                          return (
                            <li key={s.slug}>
                              <button
                                type="button"
                                onClick={() => selectSlug(s.slug)}
                                aria-current={isActive ? 'true' : undefined}
                                title={s.title}
                                className={`flex min-h-10 w-full items-start gap-2 rounded-md border-l-2 px-2 py-2 text-left text-sm leading-snug focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brief-mark ${
                                  isActive
                                    ? 'border-brief-mark bg-brief-tint font-semibold text-brief-mark'
                                    : 'border-transparent text-brief-ink hover:bg-brief-paper'
                                }`}
                              >
                                <ChevronRight className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                                {sectionNavLabel(s)}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </nav>

        <article
          ref={articleRef}
          tabIndex={-1}
          aria-label="Guide section"
          className="min-w-0 scroll-mt-4 rounded-lg border border-brief-line bg-brief-sheet px-4 py-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark sm:p-8"
        >
          <div className="mx-auto min-w-0 max-w-[71ch] [overflow-wrap:anywhere]">
            {sectionNotFound && (
              <div className="text-base leading-relaxed text-brief-ink">
                <h1 className="mb-3 font-display text-3xl font-semibold leading-tight tracking-tight">Section not found</h1>
                <p>
                  We couldn’t find “{sectionNotFound}” in this guide. It may have moved, or the link may be out of date.
                </p>
                {firstSection && (
                  <button
                    type="button"
                    onClick={() => selectSlug(firstSection.slug)}
                    className="od-public-button od-public-primary mt-5"
                  >
                    Start at {firstSection.title}
                  </button>
                )}
              </div>
            )}

            {!sectionNotFound && !showLimits && active && (
              <>
                <header className="mb-6 border-b border-brief-line pb-6">
                  <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-brief-mark">
                    <AudienceIcon audience={active.audience} className="size-4 shrink-0" />
                    <span>{ADOPTION_GROUPS.find((g) => g.id === active.group)?.title ?? active.group}</span>
                  </div>
                  <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{active.title}</h1>
                  <p className="mt-3 text-lg leading-relaxed text-brief-muted">{active.summary}</p>
                </header>
                <RouteErrorBoundary routeName={`/adopt/${active.slug}`}>
                  <Suspense fallback={<p role="status" className="text-base text-brief-muted">Loading section…</p>}>
                    <AdoptionBody slug={active.slug} onNavigateSection={selectSlug} />
                  </Suspense>
                </RouteErrorBoundary>
                {(prevSection || nextSection) && (
                  <nav
                    aria-label="Section wayfinding"
                    className="mt-8 flex flex-wrap items-stretch justify-between gap-3 border-t border-brief-line pt-6"
                  >
                    {prevSection ? (
                      <button
                        type="button"
                        onClick={() => selectSlug(prevSection.slug)}
                        className="od-public-button min-w-0"
                      >
                        <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
                        <span className="text-left">
                          <span className="block text-xs font-semibold uppercase tracking-wide text-brief-muted">Previous</span>
                          <span className="block truncate">{sectionNavLabel(prevSection)}</span>
                        </span>
                      </button>
                    ) : (
                      <span />
                    )}
                    {nextSection && (
                      <button
                        type="button"
                        onClick={() => selectSlug(nextSection.slug)}
                        className="od-public-button od-public-primary min-w-0"
                      >
                        <span className="text-right">
                          <span className="block text-xs font-semibold uppercase tracking-wide opacity-80">Next</span>
                          <span className="block truncate">{sectionNavLabel(nextSection)}</span>
                        </span>
                        <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                      </button>
                    )}
                  </nav>
                )}
              </>
            )}

            {!sectionNotFound && !showLimits && !active && (
              <div className="text-base leading-relaxed text-brief-ink">
                <h1 className="mb-3 font-display text-3xl font-semibold leading-tight tracking-tight">Section not found</h1>
                <p>This guide section isn’t available in this build.</p>
                {firstSection && (
                  <button
                    type="button"
                    onClick={() => selectSlug(firstSection.slug)}
                    className="od-public-button od-public-primary mt-5"
                  >
                    Start at {firstSection.title}
                  </button>
                )}
                {import.meta.env.DEV && (
                  <p className="mt-4 text-sm text-brief-muted">
                    Developer note: no matching entry in the adoption registry (
                    <code className="text-brief-mark">src/web/src/data/adoption/adoptionRegistry.ts</code>).
                  </p>
                )}
              </div>
            )}

            {!sectionNotFound && showLimits && (
              <>
                <header className="mb-6 flex flex-wrap items-start justify-between gap-3 border-b border-brief-line pb-6">
                  <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight">Limits register</h1>
                  <button
                    type="button"
                    onClick={() => selectSlug(lastSectionSlug)}
                    className="od-public-button"
                  >
                    Back to guide
                  </button>
                </header>
                <RouteErrorBoundary routeName="/adopt/limits">
                  <Suspense fallback={<p role="status" className="text-base text-brief-muted">Loading limits register…</p>}>
                    <LimitsBody onNavigateSection={selectSlug} />
                  </Suspense>
                </RouteErrorBoundary>
              </>
            )}
          </div>
        </article>

        <aside aria-label="Section evidence" className="min-w-0 rounded-lg border border-brief-line bg-brief-tint px-4 text-sm leading-relaxed text-brief-muted lg:col-start-2 xl:col-start-auto">
          <div className="divide-y divide-brief-line">
            <div className="py-4">
              <h2 className="mb-1.5 text-base font-semibold text-brief-ink">Who this site is for</h2>
              <p>{ADOPTION_AUDIENCES.find((a) => a.id === audience)?.blurb}</p>
            </div>

            {!sectionNotFound && !showLimits && active && (
              <div className="py-4">
                <h2 className="mb-1.5 text-base font-semibold text-brief-ink">Grounded in</h2>
                <ul className="space-y-1.5">
                  {active.evidence.map((e) => <li key={e}>{evidenceLabel(e)}</li>)}
                </ul>
                <p className="mt-2">If a claim on this page is not backed by the product, it is a bug — please report it.</p>
              </div>
            )}

            <div className="py-4">
              <h2 className="mb-1.5 text-base font-semibold text-brief-ink">Repository</h2>
              <p>
                OrbitDeck is MIT-licensed. The licence grants the software rights; an account tier is about durable
                identity, an organisation roster and retained records, not about permission to run it.
              </p>
              <a
                href="https://github.com/dev25bansal-ops/OrbitDeck"
                target="_blank"
                rel="noreferrer noopener"
                className="mt-2 inline-flex min-h-8 items-center gap-1.5 font-semibold text-brief-mark underline underline-offset-4"
              >
                View source <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            </div>

            <div className="py-4">
              <h2 className="mb-1.5 text-base font-semibold text-brief-ink">Built around Indian operations</h2>
              <p>
                The console ships Indian spacecraft as selectable models (Pixxel Firefly-01/02, GalaxEye Drishti-01,
                Dhruva P-30, ISRO IMS-1) and the real ISTRAC ground network as its station list, so a team rehearses
                against the operators and passes it actually flies.
              </p>
              <ul className="mt-2 space-y-1.5">
                <li>Spacecraft models</li>
                <li>Ground stations</li>
              </ul>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
};

export default AdoptionWorkspace;
