/**
 * cn — the class-name joiner the design system was missing.
 *
 * clsx and tailwind-merge shipped in package.json from day one but were never
 * imported anywhere; every component hand-concatenated template literals, so
 * conflicting utilities (two bg-* classes) silently resolved by CSS source
 * order instead of intent. cn() gives the UI primitives (and everything that
 * adopts them) conditional joining + last-wins Tailwind conflict resolution.
 */
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
