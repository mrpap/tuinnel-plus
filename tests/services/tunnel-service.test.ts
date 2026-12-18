import { describe, test, expect } from 'bun:test';
import { TunnelService } from '../../src/services/tunnel-service.js';
import type { TunnelBackend } from '../../src/services/backend.js';
import { memStore, memPids, fakeProc, fakeCf, fakeOrigins, cfgWith } from './helpers.js';

describe('TunnelService seams', () => {
  test('loadFromConfig reads the injected store', () => {
    const svc = new TunnelService('', memStore(cfgWith('app')), memPids());
    svc.loadFromConfig();
    expect(svc.getAll().has('app')).toBe(true);
  });

  test('TunnelService satisfies TunnelBackend', () => {
    const b: TunnelBackend = new TunnelService('', memStore(cfgWith()), memPids());
    expect(b).toBeDefined();
  });

  test('stop persists lastState stopped to the injected store', async () => {
    const store = memStore(cfgWith('app'));
    store.current.tunnels.app.lastState = 'running';
    const svc = new TunnelService('', store, memPids(), fakeCf());
    svc.loadFromConfig();
    await svc.start('app');
    await svc.stop('app');
    expect(store.current.tunnels.app.lastState).toBe('stopped');
  });
});

describe('TunnelService shutdown', () => {
  test('shutdown keeps lastState running for running tunnels', async () => {
    const cfg = cfgWith('app', 'idle');
    cfg.tunnels.app.lastState = 'running'; // as start() persists it
    const store = memStore(cfg);
    const cf = fakeCf();
    const svc = new TunnelService('', store, memPids(), cf);
    svc.loadFromConfig();
    await svc.start('app');
    await svc.shutdown();
    expect(cf.launched[0].killed).toBe(1);
    expect(store.current.tunnels.app.lastState).toBe('running');
    expect(store.current.tunnels.idle.lastState).toBe('stopped');
  });

  test('shutdown keeps lastState running for tunnels that are not up (e.g. failed auto-start)', async () => {
    const cfg = cfgWith('down1', 'down2');
    cfg.tunnels.down1.lastState = 'running';
    cfg.tunnels.down2.lastState = 'running';
    const store = memStore(cfg);
    const svc = new TunnelService('', store, memPids());
    svc.loadFromConfig();
    await svc.shutdown();
    expect(store.current.tunnels.down1.lastState).toBe('running');
    expect(store.current.tunnels.down2.lastState).toBe('running');
  });
});

describe('TunnelService rename', () => {
  function setup(...names: string[]) {
    const store = memStore(cfgWith(...names));
    const cf = fakeCf();
    const svc = new TunnelService('tok', store, memPids(), cf);
    svc.loadFromConfig();
    const events: string[] = [];
    svc.on('tunnelAdded', ({ name }) => events.push(`+${name}`));
    svc.on('tunnelRemoved', ({ name }) => events.push(`-${name}`));
    return { store, cf, svc, events };
  }

  test('renaming replaces the old tunnel in config, memory and for clients', async () => {
    const { store, cf, svc, events } = setup('app');
    await svc.update('app', { subdomain: 'web' });
    expect(Object.keys(store.current.tunnels)).toEqual(['web']);
    expect([...svc.getAll().keys()]).toEqual(['web']);
    expect(events).toEqual(['-app', '+web']);
    expect(cf.calls).toEqual(['deprovision:app', 'provision:web']);
  });

  test('renaming onto an existing name fails before touching Cloudflare', async () => {
    const { store, cf, svc } = setup('app', 'web');
    await expect(svc.update('app', { subdomain: 'web' })).rejects.toThrow('already exists');
    expect(cf.calls).toEqual([]);
    expect(svc.get('app')).toBeDefined();
    expect(Object.keys(store.current.tunnels).sort()).toEqual(['app', 'web']);
  });

  test('renaming a running tunnel starts it under the new name', async () => {
    const { svc, cf } = setup('app');
    await svc.start('app');
    await svc.update('app', { subdomain: 'web' });
    expect(cf.launched).toHaveLength(2);
    expect(cf.launched[0].killed).toBe(1);
    expect(svc.get('web')!.state).toBe('connecting');
  });
});

describe('TunnelService restart', () => {
  test('a failed restart keeps lastState running so auto-start retries it', async () => {
    const store = memStore(cfgWith('app'));
    const cf = fakeCf();
    const svc = new TunnelService('tok', store, memPids(), cf);
    svc.loadFromConfig();
    await svc.start('app');
    expect(store.current.tunnels.app.lastState).toBe('running');

    cf.launchError = new Error('binary missing');
    await expect(svc.restart('app')).rejects.toThrow('binary missing');
    expect(store.current.tunnels.app.lastState).toBe('running');
    expect(svc.get('app')!.state).toBe('error');
  });
});

describe('TunnelService stop', () => {
  test('stopping never passes through error, even when cloudflared exits non-zero', async () => {
    const cf = { ...fakeCf(), launch: async () => fakeProc(77, null) };
    const svc = new TunnelService('tok', memStore(cfgWith('app')), memPids(), cf);
    svc.loadFromConfig();
    await svc.start('app');
    const states: string[] = [];
    svc.on('stateChange', ({ state }) => states.push(state));
    await svc.stop('app');
    expect(states).not.toContain('error');
    expect(svc.get('app')!.state).toBe('stopped');
    expect(svc.get('app')!.lastError).toBeNull();
  });
});

describe('TunnelService errors', () => {
  test('the error event already carries the error message', async () => {
    const cf = fakeCf();
    cf.launchError = new Error('binary missing');
    const svc = new TunnelService('tok', memStore(cfgWith('app')), memPids(), cf);
    svc.loadFromConfig();
    const seen: Array<string | null> = [];
    svc.on('stateChange', ({ state, tunnel }) => { if (state === 'error') seen.push(tunnel.lastError); });
    await expect(svc.start('app')).rejects.toThrow('binary missing');
    expect(seen).toEqual(['binary missing']);
  });

  test('starting again clears the previous error', async () => {
    const cf = fakeCf();
    cf.launchError = new Error('binary missing');
    const svc = new TunnelService('tok', memStore(cfgWith('app')), memPids(), cf);
    svc.loadFromConfig();
    await expect(svc.start('app')).rejects.toThrow();
    cf.launchError = null;
    await svc.start('app');
    expect(svc.get('app')!.lastError).toBeNull();
  });

  test('a crash event already carries the exit message', async () => {
    const cf = fakeCf();
    const svc = new TunnelService('tok', memStore(cfgWith('app')), memPids(), cf);
    svc.loadFromConfig();
    await svc.start('app');
    const seen: Array<string | null> = [];
    svc.on('stateChange', ({ state, tunnel }) => { if (state === 'error') seen.push(tunnel.lastError); });
    (cf.launched[0].child as any).emit('exit', 1);
    expect(seen).toEqual(['cloudflared exited with code 1']);
  });
});

describe('TunnelService create', () => {
  test('without an API token it says what to do and creates nothing in Cloudflare', async () => {
    const cf = fakeCf();
    const svc = new TunnelService('', memStore(cfgWith()), memPids(), cf);
    svc.loadFromConfig();
    await expect(svc.create({ port: 3000, subdomain: 'x', zone: 'example.com' })).rejects.toThrow('No Cloudflare API token');
    expect(svc.getAll().has('x')).toBe(false);
    expect(cf.calls.filter((c: string) => c.startsWith('provision:'))).toEqual([]);
  });
});

describe('TunnelService loadFromConfig', () => {
  test('announces and returns only tunnels it did not know yet', () => {
    const store = memStore(cfgWith('app'));
    const svc = new TunnelService('tok', store, memPids());
    const added: string[] = [];
    svc.on('tunnelAdded', ({ name }) => added.push(name));
    expect(svc.loadFromConfig()).toEqual(['app']);
    store.current = cfgWith('app', 'web');
    expect(svc.loadFromConfig()).toEqual(['web']);
    expect(added).toEqual(['app', 'web']);
  });
});

describe('TunnelService reload during a recreate', () => {
  test('a reload while a tunnel is being recreated under the same name does not load the old entry', async () => {
    const store = memStore(cfgWith('app'));
    const cf = fakeCf();
    const svc = new TunnelService('tok', store, memPids(), cf);
    svc.loadFromConfig();
    // Hold the new provision open so a reload can land mid-recreate.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const provision = cf.provision.bind(cf);
    cf.provision = async (...args: Parameters<typeof cf.provision>) => { await gate; return provision(...args); };
    const added: string[] = [];
    svc.on('tunnelAdded', ({ name }) => added.push(name));

    const updating = svc.update('app', { zone: 'example.org' });
    await new Promise((r) => setTimeout(r, 10));
    expect(svc.loadFromConfig()).toEqual([]);
    release();
    await updating;
    expect(added).toEqual(['app']); // only the recreated tunnel, once
    expect(svc.get('app')!.config.zone).toBe('example.org');
  });
});

describe('TunnelService labels', () => {
  function setup(...names: string[]) {
    const store = memStore(cfgWith(...names));
    const cf = fakeCf();
    const svc = new TunnelService('tok', store, memPids(), cf);
    svc.loadFromConfig();
    const changes: Array<{ name: string; label?: string }> = [];
    svc.on('stateChange', ({ name, tunnel }) => changes.push({ name, label: tunnel.config.label }));
    return { store, cf, svc, changes };
  }

  test('create saves the trimmed label', async () => {
    const { store, svc } = setup();
    await svc.create({ port: 3000, subdomain: 'api', zone: 'example.com', label: '  Revolter API ' });
    expect(store.current.tunnels.api.label).toBe('Revolter API');
    expect(svc.get('api')!.config.label).toBe('Revolter API');
  });

  test('create leaves a blank label out of the config', async () => {
    const { store, svc } = setup();
    await svc.create({ port: 3000, subdomain: 'api', zone: 'example.com', label: '   ' });
    expect('label' in store.current.tunnels.api).toBe(false);
  });

  test('changing only the label saves it, tells clients and keeps a running tunnel up', async () => {
    const { store, cf, svc, changes } = setup('app');
    await svc.start('app');
    changes.length = 0;
    await svc.update('app', { label: 'Revolter App' });
    expect(store.current.tunnels.app.label).toBe('Revolter App');
    expect(cf.launched).toHaveLength(1);
    expect(cf.launched[0].killed).toBe(0);
    expect(svc.get('app')!.state).toBe('connecting');
    expect(changes).toEqual([{ name: 'app', label: 'Revolter App' }]);
  });

  test('changing the label of a running tunnel keeps it marked running, so it comes back after a restart', async () => {
    const { store, svc } = setup('app');
    await svc.start('app');
    await svc.update('app', { label: 'Revolter App' });
    expect(store.current.tunnels.app.lastState).toBe('running');
  });

  test('changing the label of a tunnel stopped since loading keeps it marked stopped', async () => {
    const cfg = cfgWith('app');
    cfg.tunnels.app.lastState = 'running';
    const store = memStore(cfg);
    const svc = new TunnelService('tok', store, memPids(), fakeCf());
    svc.loadFromConfig();
    await svc.start('app');
    await svc.stop('app');
    await svc.update('app', { label: 'Revolter App' });
    expect(store.current.tunnels.app.lastState).toBe('stopped');
  });

  test('changing the label of a stopped tunnel also tells clients', async () => {
    const { svc, changes } = setup('app');
    await svc.update('app', { label: 'Revolter App' });
    expect(changes).toEqual([{ name: 'app', label: 'Revolter App' }]);
  });

  test('an empty label clears it', async () => {
    const { store, svc } = setup('app');
    await svc.update('app', { label: 'Revolter App' });
    await svc.update('app', { label: '' });
    expect('label' in store.current.tunnels.app).toBe(false);
    expect(svc.get('app')!.config.label).toBeUndefined();
  });

  test('changing the port of a running tunnel still restarts it', async () => {
    const { cf, svc } = setup('app');
    await svc.start('app');
    await svc.update('app', { port: 4000 });
    expect(cf.launched).toHaveLength(2);
    expect(cf.launched[0].killed).toBe(1);
  });

  test('renaming keeps the label', async () => {
    const { store, svc } = setup('app');
    await svc.update('app', { label: 'Revolter App' });
    await svc.update('app', { subdomain: 'web' });
    expect(store.current.tunnels.web.label).toBe('Revolter App');
    expect(svc.get('web')!.config.label).toBe('Revolter App');
  });

  test('a label longer than 60 characters is refused', async () => {
    const { store, svc } = setup('app');
    await expect(svc.update('app', { label: 'x'.repeat(61) })).rejects.toThrow('60 characters');
    expect('label' in store.current.tunnels.app).toBe(false);
  });
});

describe('TunnelService origin', () => {
  const v4 = { v4: true, v6: false };
  const v6 = { v4: false, v6: true };
  const none = { v4: false, v6: false };

  function setup(answers = none, localhost = { v4: true, v6: true }) {
    const store = memStore(cfgWith('app'));
    const cf = fakeCf();
    const origins = fakeOrigins(answers, localhost);
    const svc = new TunnelService('tok', store, memPids(), cf, origins);
    svc.loadFromConfig();
    return { store, cf, origins, svc };
  }

  test('a tunnel started while nothing answers points at localhost and reports the service as silent', async () => {
    const { cf, svc } = setup(none);
    await svc.start('app');
    expect(cf.origins).toEqual(['app@localhost']);
    expect(svc.get('app')!.originHost).toBe('localhost');
    expect(svc.get('app')!.origin).toBe('silent');
  });

  test('a stopped tunnel reports no origin', async () => {
    const { svc } = setup(v4);
    expect(svc.get('app')!.origin).toBeNull();
    await svc.start('app');
    expect(svc.get('app')!.origin).toBe('answering');
    await svc.stop('app');
    expect(svc.get('app')!.origin).toBeNull();
    expect(svc.get('app')!.originHost).toBeNull();
  });

  test('when the service comes up, the check reports it and emits a change, without touching Cloudflare', async () => {
    const { cf, origins, svc } = setup(none);
    await svc.start('app');
    const seen: Array<string | null> = [];
    svc.on('stateChange', (e: { tunnel: { origin: string | null } }) => seen.push(e.tunnel.origin));

    origins.answers = v6;
    await svc.checkOrigins();
    expect(svc.get('app')!.origin).toBe('answering');
    expect(seen).toEqual(['answering']);
    expect(cf.calls.filter((c) => c.startsWith('setOrigin'))).toEqual([]);

    await svc.checkOrigins(); // no change, no event
    expect(seen).toEqual(['answering']);

    origins.answers = none;
    await svc.checkOrigins();
    expect(seen).toEqual(['answering', 'silent']);
  });

  test('a service only on ::1 where localhost is IPv4-only gets the tunnel pointed at [::1], once, with a log line', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    expect(cf.origins).toEqual(['app@localhost']);

    origins.answers = v6;
    await svc.checkOrigins();
    await svc.checkOrigins();
    expect(cf.origins).toEqual(['app@localhost', 'app@[::1]']);
    expect(svc.get('app')!.originHost).toBe('[::1]');
    expect(svc.get('app')!.connections.at(-1)!.message).toContain('[::1]:3000');

    // Back on IPv4: localhost reaches it again
    origins.answers = v4;
    await svc.checkOrigins();
    expect(cf.origins.at(-1)).toBe('app@localhost');
  });

  test('a service that stops does not re-point the tunnel', async () => {
    const { cf, origins, svc } = setup(v6, v4);
    await svc.start('app');
    expect(cf.origins).toEqual(['app@[::1]']);
    origins.answers = none;
    await svc.checkOrigins();
    expect(cf.origins).toEqual(['app@[::1]']);
    expect(svc.get('app')!.origin).toBe('silent');
  });

  test('a failed re-point is retried on the next check and logged once', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    origins.answers = v6;
    cf.setOriginError = new Error('network down');
    await svc.checkOrigins();
    await svc.checkOrigins();
    expect(svc.get('app')!.originHost).toBe('localhost');
    const warnings = svc.get('app')!.connections.filter((e) => e.level === 'WRN');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('network down');

    cf.setOriginError = null;
    await svc.checkOrigins();
    expect(svc.get('app')!.originHost).toBe('[::1]');
  });

  test('a service answering on both addresses keeps the tunnel on 127.0.0.1, as before', async () => {
    const { cf, svc } = setup({ v4: true, v6: true });
    await svc.start('app');
    expect(cf.origins).toEqual(['app@127.0.0.1']);
  });

  test('stopped tunnels are not checked', async () => {
    const { origins, svc } = setup(v4);
    await svc.checkOrigins();
    expect(origins.probes).toBe(0);
  });

  test('a check that overlaps a running one is skipped', async () => {
    const { origins, svc } = setup(v4);
    await svc.start('app');
    origins.probes = 0;
    await Promise.all([svc.checkOrigins(), svc.checkOrigins()]);
    expect(origins.probes).toBe(1);
  });

  test('a result is dropped when the tunnel was stopped while it was being checked', async () => {
    const { origins, svc } = setup(none);
    await svc.start('app');
    let release!: () => void;
    origins.probe = () => new Promise((r) => { release = () => r(v4); });
    const check = svc.checkOrigins();
    await new Promise((r) => setTimeout(r, 0));
    await svc.stop('app');
    release();
    await check;
    expect(svc.get('app')!.origin).toBeNull();
  });

  test('the monitor runs checks on an interval until shutdown', async () => {
    const { origins, svc } = setup(none);
    await svc.start('app');
    origins.probes = 0;
    svc.startOriginMonitor({ silentMs: 10, answeringMs: 10 });
    const deadline = Date.now() + 3000;
    while (origins.probes < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    await svc.shutdown();
    const after = origins.probes;
    expect(after).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 50));
    expect(origins.probes).toBe(after);
  });

  test('the monitor checks a silent service often and an answering one less often', async () => {
    const { origins, svc } = setup(v4);
    await svc.start('app');
    let now = 1_000_000;
    origins.probes = 0;
    await svc.checkDueOrigins(now, { silentMs: 5000, answeringMs: 15000 }); // first check is due at once
    expect(origins.probes).toBe(1);
    now += 5000;
    await svc.checkDueOrigins(now, { silentMs: 5000, answeringMs: 15000 });
    expect(origins.probes).toBe(1); // answering: not due yet
    now += 10000;
    await svc.checkDueOrigins(now, { silentMs: 5000, answeringMs: 15000 });
    expect(origins.probes).toBe(2);

    origins.answers = none; // goes silent: checked every 5 s from then on
    now += 15000;
    await svc.checkDueOrigins(now, { silentMs: 5000, answeringMs: 15000 });
    expect(svc.get('app')!.origin).toBe('silent');
    now += 5000;
    await svc.checkDueOrigins(now, { silentMs: 5000, answeringMs: 15000 });
    expect(origins.probes).toBe(4);
  });

  test('a re-point still in flight when the tunnel restarts on a new port finishes before the restart writes its own target', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    origins.answers = v6;
    let release!: () => void;
    const realSetOrigin = cf.setOrigin.bind(cf);
    cf.setOrigin = async (spec, token) => {
      await new Promise<void>((r) => { release = r; });
      return realSetOrigin(spec, token);
    };
    await svc.checkOrigins(); // starts the write, doesn't wait for it
    origins.answers = none;
    const restart = svc.update('app', { port: 4000 });
    await new Promise((r) => setTimeout(r, 5));
    expect(cf.origins).toEqual(['app@localhost']); // restart is waiting for the write
    release();
    await restart;
    expect(cf.origins).toEqual(['app@localhost', 'app@[::1]', 'app@localhost']);
    expect(svc.get('app')!.originHost).toBe('localhost');
    expect(svc.get('app')!.config.port).toBe(4000);
  });

  test('a restart cancels a re-point that is still in flight instead of waiting for it', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    origins.answers = v6;
    cf.setOrigin = (_spec, _token, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('cancelled')));
    });
    await svc.checkOrigins();
    origins.answers = none;
    await svc.restart('app'); // would hang if it waited for the write
    expect(svc.get('app')!.originHost).toBe('localhost');
    expect(svc.get('app')!.connections.filter((e) => e.level === 'WRN')).toEqual([]);
  });

  test('a later re-point failure is logged again after the service moved to where no re-point was needed', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    cf.setOriginError = new Error('network down');
    origins.answers = v6;
    await svc.checkOrigins();
    origins.answers = v4; // localhost reaches it: nothing to do
    await svc.checkOrigins();
    origins.answers = v6;
    await svc.checkOrigins();
    await svc.checkOrigins();
    expect(svc.get('app')!.connections.filter((e) => e.level === 'WRN')).toHaveLength(2);
  });

  test('a slow re-point does not hold up checks of other tunnels', async () => {
    const store = memStore(cfgWith('app', 'web'));
    const cf = fakeCf();
    const origins = fakeOrigins(none, v4);
    const svc = new TunnelService('tok', store, memPids(), cf, origins);
    svc.loadFromConfig();
    await svc.start('app');
    await svc.start('web');
    cf.setOrigin = () => new Promise(() => {}); // never finishes
    origins.answers = v6;
    await svc.checkOrigins();
    origins.answers = none;
    await svc.checkOrigins(); // must not hang behind app's write
    expect(svc.get('web')!.origin).toBe('silent');
  });

  test('a check is not used for a re-point when the port changed while it ran', async () => {
    const { cf, origins, svc } = setup(none, v4);
    await svc.start('app');
    let release!: (a: { v4: boolean; v6: boolean }) => void;
    origins.probe = () => new Promise((r) => { release = r; });
    const check = svc.checkOrigins();
    await new Promise((r) => setTimeout(r, 0));
    // A config change lands without a restart yet (as while the old process is being stopped)
    svc.get('app')!.config = { ...svc.get('app')!.config, port: 4000 };
    release(v6);
    await check;
    expect(cf.calls.filter((c) => c.startsWith('setOrigin'))).toEqual([]);
  });

  test('a tunnel whose cloudflared exits forgets its origin', async () => {
    const { cf, svc } = setup(none);
    await svc.start('app');
    (cf.launched[0].child as unknown as { emit(e: string, c: number): void }).emit('exit', 1);
    expect(svc.get('app')!.state).toBe('error');
    expect(svc.get('app')!.origin).toBeNull();
    expect(svc.get('app')!.originHost).toBeNull();
  });

  test('a failed start leaves no origin', async () => {
    const { cf, svc } = setup(v4);
    cf.launchError = new Error('binary missing');
    await expect(svc.start('app')).rejects.toThrow('binary missing');
    expect(svc.get('app')!.origin).toBeNull();
    expect(svc.get('app')!.originHost).toBeNull();
  });
});

describe('TunnelService overlapping starts', () => {
  /** A Cloudflare fake whose provision waits until released, so a start can be caught halfway. */
  function slowSetup(names: string[] = ['app']) {
    const store = memStore(cfgWith(...names));
    const cf = fakeCf();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const ports: number[] = [];
    const provision = cf.provision.bind(cf);
    cf.provision = async (spec, token, opts) => { ports.push(spec.port); await gate; return provision(spec, token, opts); };
    const svc = new TunnelService('tok', store, memPids(), cf, fakeOrigins());
    svc.loadFromConfig();
    return { store, cf, svc, ports, release };
  }

  test('a start while the same tunnel is starting joins it instead of launching a second cloudflared', async () => {
    const { cf, svc, release } = slowSetup();
    const first = svc.start('app');
    const second = svc.start('app');
    release();
    await Promise.all([first, second]);
    expect(cf.launched).toHaveLength(1);
  });

  test('a stop while the tunnel is starting cancels the start without waiting for Cloudflare', async () => {
    const { store, cf, svc, release } = slowSetup();
    store.current.tunnels.app.lastState = 'running';
    const start = svc.start('app');
    await svc.stop('app'); // returns although provision never finished
    await start; // a start cancelled by the user isn't a failure
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(cf.launched).toHaveLength(0);
    expect(svc.get('app')!.state).toBe('stopped');
    expect(store.current.tunnels.app.lastState).toBe('stopped');
  });

  test('a cloudflared that was being launched when the start was cancelled is stopped', async () => {
    const store = memStore(cfgWith('app'));
    const cf = fakeCf();
    let releaseLaunch!: () => void;
    const launch = cf.launch.bind(cf);
    cf.launch = async (t) => { await new Promise<void>((r) => { releaseLaunch = r; }); return launch(t); };
    const svc = new TunnelService('tok', store, memPids(), cf, fakeOrigins());
    svc.loadFromConfig();
    const start = svc.start('app');
    while (!releaseLaunch) await new Promise((r) => setTimeout(r, 0));
    await svc.stop('app');
    await start;
    releaseLaunch();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(cf.launched).toHaveLength(1);
    expect(cf.launched[0].killed).toBe(1);
    expect(svc.get('app')!.state).toBe('stopped');
  });

  test('shutdown while a tunnel is starting cancels it, and no start begins after', async () => {
    const { cf, svc } = slowSetup();
    const start = svc.start('app');
    await svc.shutdown();
    await start;
    expect(cf.launched).toHaveLength(0);
    await expect(svc.start('app')).rejects.toThrow('shutting down');
  });

  test('deleting a tunnel while it is starting cancels the start, so no cloudflared outlives it', async () => {
    const { cf, svc, ports, release } = slowSetup();
    const start = svc.start('app');
    while (ports.length === 0) await new Promise((r) => setTimeout(r, 0));
    const del = svc.delete('app');
    await new Promise((r) => setTimeout(r, 5));
    // Cloudflare cleanup waits for the start's own Cloudflare calls, which could otherwise recreate the tunnel after it
    expect(cf.calls).not.toContain('deprovision:app');
    release();
    await del;
    await start;
    expect(cf.launched).toHaveLength(0);
    expect(svc.get('app')).toBeUndefined();
    expect(cf.calls.indexOf('provision:app')).toBeLessThan(cf.calls.indexOf('deprovision:app'));
  });

  test('a restart during a start provisions only after the cancelled start\'s Cloudflare calls have settled', async () => {
    const { cf, svc, ports, release } = slowSetup();
    const start = svc.start('app');
    while (ports.length === 0) await new Promise((r) => setTimeout(r, 0));
    const restart = svc.restart('app');
    await start;
    await new Promise((r) => setTimeout(r, 5));
    expect(ports).toHaveLength(1); // the new start waits; two creates for one name could race
    release();
    await restart;
    expect(ports).toHaveLength(2);
    expect(cf.launched).toHaveLength(1);
  });

  test('tunnels left to auto-start when the service shuts down are not reported as failures', async () => {
    const store = memStore(cfgWith('a', 'b'));
    store.current.tunnels.a.lastState = 'running';
    store.current.tunnels.b.lastState = 'running';
    const cf = fakeCf();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const provision = cf.provision.bind(cf);
    cf.provision = async (spec, token, opts) => { await gate; return provision(spec, token, opts); };
    const svc = new TunnelService('tok', store, memPids(), cf, fakeOrigins());
    svc.loadFromConfig();
    const auto = svc.autoStart();
    await new Promise((r) => setTimeout(r, 5));
    const shutdown = svc.shutdown();
    release();
    await shutdown;
    expect(await auto).toEqual([]);
    expect(cf.launched).toHaveLength(0);
  });

  test('a port change while the tunnel is starting restarts it on the new port', async () => {
    const { cf, svc, ports, release } = slowSetup();
    const start = svc.start('app');
    while (ports.length === 0) await new Promise((r) => setTimeout(r, 0)); // provisioning port 3000
    const update = svc.update('app', { port: 4000 });
    release();
    await update;
    await start;
    expect(ports).toEqual([3000, 4000]);
    expect(cf.launched).toHaveLength(1);
    expect(svc.get('app')!.state).toBe('connecting');
  });

  test('renaming a tunnel while it is starting leaves one cloudflared, for the new name', async () => {
    const { cf, svc, ports, release } = slowSetup();
    const start = svc.start('app');
    while (ports.length === 0) await new Promise((r) => setTimeout(r, 0));
    const update = svc.update('app', { subdomain: 'web' });
    release();
    await update;
    await start;
    expect(cf.launched).toHaveLength(1);
    expect(cf.launched[0].killed).toBe(0);
    expect(svc.get('web')).toBeDefined();
  });
});
