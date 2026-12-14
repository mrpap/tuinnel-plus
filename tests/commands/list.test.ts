import { describe, test, expect, afterEach, spyOn } from 'bun:test';
import { writeConfig } from '../../src/config/store.js';
import { listCommand } from '../../src/commands/list.js';

const tunnel = (subdomain: string, port: number, label?: string) =>
  ({ port, subdomain, zone: 'example.com', protocol: 'http' as const, ...(label ? { label } : {}) });

afterEach(() => writeConfig({ version: 1, tunnels: {} }));

async function capture(fn: () => Promise<void>): Promise<string> {
  let out = '';
  const write = spyOn(process.stdout, 'write').mockImplementation((s: any) => { out += String(s); return true; });
  const log = spyOn(console, 'log').mockImplementation((s: any) => { out += `${s}\n`; });
  try { await fn(); } finally { write.mockRestore(); log.mockRestore(); }
  return out;
}

describe('list', () => {
  test('shows display names and sorts by them', async () => {
    writeConfig({ version: 1, tunnels: { web: tunnel('web', 3000, 'Revolter Web'), peggo: tunnel('peggo', 4322), api: tunnel('api', 8001, 'Revolter API') } });
    const out = await capture(() => listCommand({}));
    expect(out).toContain('Display name');
    const rows = ['peggo', 'Revolter API', 'Revolter Web'].map((s) => out.indexOf(s));
    expect(rows.every((i) => i > 0)).toBe(true);
    expect([...rows].sort((a, b) => a - b)).toEqual(rows);
  });

  test('JSON carries the display name, null without one', async () => {
    writeConfig({ version: 1, tunnels: { api: tunnel('api', 8001, 'Revolter API'), peggo: tunnel('peggo', 4322) } });
    const out = JSON.parse(await capture(() => listCommand({ json: true })));
    expect(out.map((r: any) => [r.name, r.label])).toEqual([['peggo', null], ['api', 'Revolter API']]);
  });
});
