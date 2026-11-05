/**
 * PlanBadge — the compact plan/trial indicator for a header or console corner.
 *
 * WHAT IT SHOWS
 * ─────────────
 * The plan the CURRENT SEAT is on, and nothing else. Two states, and they are
 * visually distinct because they mean different things:
 *
 *   • "Trial" — the seat has NO organisation account. This is NOT a downgrade
 *     and NOT a restricted mode: a seat with no account keeps the platform
 *     defaults it has always had (src/shared/commercial.ts — "the trial mode is
 *     not a rung on it, it is the absence of an account"). The badge therefore
 *     never says "limited" and never shows a shortfall.
 *   • A named plan ("Community", "University", …) — the account's plan.
 *
 * WHAT IT NEVER SHOWS
 * ───────────────────
 * It never shows a ROOM count or a TRAINEE count. Those are not commercial
 * allowances: `maxRooms` is an organisation-level concurrency bound and
 * `maxTraineesPerRoom` is the room's own concurrent safety cap. The commercial
 * unit is the NAMED SEAT, so the badge's only number is the named-seat usage
 * (and even that is optional).
 *
 * It never re-derives the plan: the name comes from the server-resolved
 * `EntitlementSet.planName`, so the badge cannot disagree with the server
 * about what the customer bought.
 *
 * The badge is PASSIVE — it subscribes to the entitlement cache and does not
 * fetch. Whoever owns the refresh (the pricing surface) pushes the new set
 * into the cache and the badge updates itself.
 */
import React, { useEffect, useState } from 'react';
import { ShieldCheck, Users } from 'lucide-react';
import type { EntitlementSet } from '@shared/commercial';
import { getCurrentEntitlements, subscribeEntitlements } from '../../services/commercialService';

export interface PlanBadgeProps {
  /**
   * An explicit entitlement set. When supplied the badge renders exactly that
   * and does NOT subscribe (used by tests and by callers that already hold the
   * resolved set). When omitted it follows the live cache.
   */
  entitlements?: EntitlementSet | null;
  /** Makes the badge a button — typically to open the pricing surface. */
  onClick?: () => void;
  /** Extra classes on the pill. */
  className?: string;
}

/**
 * The badge's own text.
 *
 * The distinction between "Trial" and a named plan is the whole point of this
 * component, so it is asserted directly on the rendered badge (its
 * `aria-label` carries the label verbatim) rather than through a separate
 * export — a module that exports a component AND a plain function breaks the
 * fast-refresh boundary the rest of the app keeps.
 */
function planBadgeLabel(entitlements: EntitlementSet): string {
  return entitlements.trial ? 'Trial' : entitlements.planName;
}

/** The named-seat usage line, or null when there is nothing to say. */
function seatUsage(entitlements: EntitlementSet): string | null {
  if (entitlements.trial) return null;
  if (entitlements.namedSeatsTotal === null) return 'seats by contract';
  return `${entitlements.namedSeatsUsed}/${entitlements.namedSeatsTotal} named seats`;
}

export function PlanBadge({ entitlements, onClick, className }: PlanBadgeProps): React.ReactElement {
  const [live, setLive] = useState<EntitlementSet>(() => entitlements ?? getCurrentEntitlements());

  useEffect(() => {
    if (entitlements) {
      setLive(entitlements);
      return;
    }
    return subscribeEntitlements(setLive);
  }, [entitlements]);

  const label = planBadgeLabel(live);
  const seats = seatUsage(live);
  const suspended = !live.trial && live.status !== 'active';

  // Trial is neutral: the absence of an account, not a downgrade — same info tone as a named plan.
  const tone = 'bg-mcc-info/10 border-mcc-info/60 text-mcc-info';

  const title = live.trial
    ? 'Trial seat — no organisation account. The platform defaults and the full baseline still apply.'
    : `${live.planName} plan — ${seats ?? 'named seats by contract'}`;

  const inner = (
    <>
      {live.trial ? (
        <Users className="w-3 h-3 shrink-0" aria-hidden="true" />
      ) : (
        <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
      )}
      <span className="truncate">{label}</span>
      {suspended ? (
        <span className="text-mcc-critical" title={`Subscription status: ${live.status}`}>
          {live.status}
        </span>
      ) : null}
      {seats ? <span className="text-mcc-dim font-normal normal-case">{seats}</span> : null}
    </>
  );

  const base =
    `inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-mono font-bold uppercase tracking-wider ${tone}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-label={`Current plan: ${label}. Open pricing and plans.`}
        className={`${base} hover:brightness-125 transition ${className ?? ''}`}
      >
        {inner}
      </button>
    );
  }

  return (
    <span title={title} aria-label={`Current plan: ${label}`} className={`${base} ${className ?? ''}`}>
      {inner}
    </span>
  );
}

export default PlanBadge;
