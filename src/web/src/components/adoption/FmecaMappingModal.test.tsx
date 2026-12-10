import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatFmecaCoverageNotes, mapFmeca, SHIPPED_FAULTS } from '../../data/fmecaMapping';
import { FmecaMappingModal } from './FmecaMappingModal';

const samples = [
  'POWER_RAIL_FAILURE',
  'Dropout on the downlink',
  'Solar array deployment hinge stuck',
];

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const queryDownload = () => screen.queryByRole('button', { name: 'Download coverage notes' });

afterEach(cleanup);

describe('Pilot coverage mapper', () => {
  it('loads the optional sample without replacing entered lines', () => {
    render(<FmecaMappingModal onClose={vi.fn()} />);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /your failure modes/i });
    const sample = button('Load sample lines');
    expect(button('Map my FMECA').disabled).toBe(true);
    expect(queryDownload()).toBeNull();
    expect(box.placeholder).toContain('POWER_RAIL_FAILURE');

    fireEvent.change(box, { target: { value: 'Antenna deployment failure' } });
    // The sample button stays available: an explicit click replaces the text.
    expect(sample.disabled).toBe(false);
    fireEvent.click(sample);
    expect(box.value).toBe(samples.join('\n'));

    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(sample);
    expect(box.value).toBe(samples.join('\n'));
    expect(screen.queryByTestId('fmeca-results')).toBeNull();
    expect(queryDownload()).toBeNull();
  });

  it('states the shipped fault count from the shared vocabulary, not a hardcoded word', () => {
    render(<FmecaMappingModal onClose={vi.fn()} />);
    const aside = screen.getByRole('complementary');
    // The caption must carry the count the vocabulary actually ships (7 today), so a
    // future contributed fault cannot leave this prose claiming the old number.
    expect(aside.textContent).toContain(`${SHIPPED_FAULTS.length} fault models`);
    expect(screen.getByText(new RegExp(`The ${SHIPPED_FAULTS.length} fault models the twin implements today\\.`))).toBeTruthy();
  });

  it('distinguishes exact, suggested and unmatched results and hides stale exports', () => {
    const openAdoption = vi.fn();
    render(<FmecaMappingModal onClose={vi.fn()} onOpenAdoption={openAdoption} />);
    fireEvent.click(button('Load sample lines'));
    fireEvent.click(button('Map my FMECA'));

    const results = within(screen.getByTestId('fmeca-results'));
    expect(results.getByText('Candidate matches')).toBeTruthy();
    expect(results.getByText(/exact vocabulary match/i)).toBeTruthy();
    expect(results.getByText(/suggested from wording/i)).toBeTruthy();
    expect(results.getByText(samples[2])).toBeTruthy();
    expect(results.getByText('No matching fault model found for this line. Try different wording or add a synonym.')).toBeTruthy();
    expect(results.getByText(/not verified coverage/i)).toBeTruthy();
    expect(queryDownload()).not.toBeNull();
    expect(screen.getByText(/mapping stays in this tab/i).textContent).toMatch(/downloaded notes include your input/i);

    fireEvent.click(button('Open the adoption guide'));
    expect(openAdoption).toHaveBeenCalledOnce();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: samples[2] } });
    expect(screen.queryByTestId('fmeca-results')).toBeNull();
    expect(queryDownload()).toBeNull();

    fireEvent.click(button('Map my FMECA'));
    expect(queryDownload()).not.toBeNull();
    fireEvent.click(button('Clear and start over'));
    expect(queryDownload()).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('');
  });

  it('keeps both review outcomes legible even when one has no rows', () => {
    render(<FmecaMappingModal onClose={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: /your failure modes/i });

    fireEvent.change(box, { target: { value: samples[2] } });
    fireEvent.click(button('Map my FMECA'));
    expect(screen.getByText('No candidate models for these lines.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Candidate matches: 0. No match found: 1.');

    fireEvent.change(box, { target: { value: samples[0] } });
    fireEvent.click(button('Map my FMECA'));
    expect(screen.getByText('No unmatched lines in this review.')).toBeTruthy();
    expect(screen.queryByText('No candidate models for these lines.')).toBeNull();
  });

  it('exports each reviewed line in input order with its verdict and sharing reminder', () => {
    const notes = formatFmecaCoverageNotes(mapFmeca([samples[2], '', samples[0], samples[1]]));
    expect(notes).toContain('3 lines reviewed: 2 candidate matches, 1 with no match found.');
    expect(notes).toContain('not that it reproduces your spacecraft');
    expect(notes).toContain('Share only approved, redacted copies.');
    expect(notes.trimEnd().split('\n').slice(-3)).toEqual([
      'Solar array deployment hinge stuck → no match found',
      'POWER_RAIL_FAILURE → POWER_RAIL_FAILURE [exact vocabulary]',
      'Dropout on the downlink → COMMS_LINK_LOSS [suggested; confirm in a scenario]',
    ]);
  });
});
