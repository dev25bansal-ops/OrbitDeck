/**
 * ConsoleButton — the shared small-console button (design-system primitive).
 *
 * WindowManagerShell repeated the same bordered dim button string four times
 * in one file (WindowFrame solved it with a local TITLE_BTN constant — the
 * pattern existed, it just was never shared). This is the token-derived
 * primitive: quiet by default, `active` for pressed/selected states, sizes
 * for the 9px taskbar chips and the 10px panel buttons.
 */
import React from 'react';
import { cn } from '../../lib/cn';

type ConsoleButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /**
   * Pressed / selected visual state.
   *
   * W59/ISS-34: this MIRRORS into `aria-pressed` unless the caller supplies an
   * explicit `aria-pressed` of their own (theirs always wins). The previous
   * contract — "aria-pressed is the caller's to set" — made a silent
   * accessibility regression the default: a caller who passed `active` and
   * forgot aria-pressed shipped a toggle button that announced as an ordinary
   * button, and a screen-reader operator could not tell which item in a
   * selected-state group was selected. Mirroring fixes the default without
   * changing the prop type or any existing call site's markup.
   */
  active?: boolean;
  size?: 'sm' | 'md';
};

export const ConsoleButton: React.FC<ConsoleButtonProps> = ({
  active = false,
  size = 'md',
  className,
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    aria-pressed={rest['aria-pressed'] ?? (active || undefined)}
    className={cn(
      'rounded border font-mono font-bold uppercase tracking-[0.12em] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
      size === 'sm' ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-1 text-[10px]',
      active
        ? 'border-mcc-info bg-mcc-info/15 text-mcc-info'
        : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:border-mcc-info/60 hover:text-mcc-text',
      className,
    )}
    {...rest}
  />
);

export default ConsoleButton;
