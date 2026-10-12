import { describe, expect, it, vi } from 'vitest';
describe('pino dbg', () => {
  it('does pino write via process.stdout.write?', async () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((c: unknown) => { written.push(String(c)); return true; }) as any);
    const { default: pino } = await import('pino');
    const lg = pino({ level: process.env.LOG_LEVEL ?? 'silent' });
    lg.warn('MARKER-FOO-123 bar');
    lg.info('MARKER-INFO-456');
    // allow microtasks
    for (let i=0;i<20;i++) await Promise.resolve();
    await new Promise(r => setImmediate(r));
    console.log('DBGLEN', written.length);
    console.log('DBG0', written[0]);
    expect(true).toBe(true);
  });
});
