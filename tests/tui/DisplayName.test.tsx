import { describe, test, expect } from 'bun:test';
import React from 'react';
import { render } from 'ink-testing-library';
import { EventEmitter } from 'events';
import { App } from '../../src/tui/App.js';
import type { TunnelRuntime } from '../../src/types.js';
import { press } from './wait.js';

const DOWN = '\x1B[B';

function makeTunnel(name: string, port: number, label?: string): TunnelRuntime {
  return {
    name,
    config: { port, subdomain: name, zone: 'example.com', protocol: 'http' as const, ...(label ? { label } : {}) },
    state: 'connected',
    pid: null,
    tunnelId: null,
    publicUrl: `https://${name}.example.com`,
    connectorToken: null,
    metricsPort: null,
    connectedAt: 0,
    lastError: null,
    connections: [],
  };
}

class MockTunnelService extends EventEmitter {
  constructor(private tunnels: Map<string, TunnelRuntime>) { super(); }
  getAll() { return new Map(this.tunnels); }
  get(name: string) { return this.tunnels.get(name); }
  async create() { return 'test'; }
  async update() {}
  async delete() {}
  async start() {}
  async stop() {}
  async restart() {}
}

function renderApp(tunnels: TunnelRuntime[]) {
  const service = new MockTunnelService(new Map(tunnels.map((t) => [t.name, t])));
  return render(
    <App tunnelService={service as any} zones={[{ id: 'z1', name: 'example.com' }]} defaultZone="example.com" onShutdown={async () => {}} />,
  );
}

const sidebarOrder = (frame: string, texts: string[]) => texts.map((s) => frame.indexOf(s));

describe('display names in the dashboard', () => {
  const tunnels = () => [makeTunnel('zeta', 3000, 'Alpha site'), makeTunnel('web', 3010, 'Revolter Web'), makeTunnel('mid', 3020)];

  test('the sidebar shows display names, sorted by them', () => {
    const frame = renderApp(tunnels()).lastFrame()!;
    const at = sidebarOrder(frame, ['Alpha site', 'mid', 'Revolter Web']);
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test('the first tunnel in display order starts selected, and arrows follow that order', async () => {
    const { lastFrame, stdin } = renderApp(tunnels());
    expect(lastFrame()).toContain('zeta.example.com');
    await press({ stdin, lastFrame }, DOWN);
    expect(lastFrame()).toContain('mid.example.com');
  });

  test('the details show the display name', () => {
    expect(renderApp(tunnels()).lastFrame()).toContain('Name:   Alpha site');
  });

  test('search matches display names', async () => {
    const { lastFrame, stdin } = renderApp(tunnels());
    await press({ stdin, lastFrame }, '/');
    await press({ stdin, lastFrame }, 'revolter');
    const frame = lastFrame()!;
    expect(frame).toContain('Revolter Web');
    expect(frame).not.toContain('Alpha site');
  });
});
