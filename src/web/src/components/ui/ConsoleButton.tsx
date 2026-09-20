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
  /** Pressed / selected visual state (aria-pressed is the caller's to set). */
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
    className={cn(
      'rounded border font-mono font-bold uppercase tracking-[0.12em] transition-colors cursor-pointer',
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
