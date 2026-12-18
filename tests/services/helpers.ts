import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';
import type { Config } from '../../src/config/schema.js';
import type { ConfigStore } from '../../src/config/store.js';
import type { CloudflaredProcess } from '../../src/cloudflared/process.js';
import type { PidOps, CloudflareOps, OriginOps } from '../../src/services/tunnel-service.js';
import type { LoopbackSet } from '../../src/utils/origin.js';

export function memStore(initial: Config): ConfigStore & { current: Config } {
  const store = {
    current: structuredClone(initial),
    read: () => structuredClone(store.current),
    write: (c: Config) => { store.current = structuredClone(c); },
  };
  return store;
}

/** In-memory pid ops so tests never touch the real pid file. */
export function memPids(): PidOps & { entries: Map<string, number> } {
  const entries = new Map<string, number>();
  return {
    entries,
    write: (name, pid) => { entries.set(name, pid); },
    remove: (name) => { entries.delete(name); },
  };
}

/** `exitCode` is what the process reports when killed; real cloudflared gives null on SIGTERM. */
export function fakeProc(pid = 4242, exitCode: number | null = 0): CloudflaredProcess & { killed: number } {
  const child = new EventEmitter() as unknown as ChildProcess;
  const proc = {
    child,
    pid,
    killed: 0,
    async kill() {
      proc.killed++;
      (child as unknown as EventEmitter).emit('exit', exitCode);
    },
    onStderr() {},
  };
  return proc;
}

export function cfgWith(...names: string[]): Config {
  const tunnels: Config['tunnels'] = {};
  for (const n of names) {
    tunnels[n] = { port: 3000, subdomain: n, zone: 'example.com', protocol: 'http', lastState: 'stopped' };
  }
  return { version: 1, tunnels };
}

/** In-memory Cloudflare: records calls, never touches the network or spawns cloudflared. */
export function fakeCf(): CloudflareOps & {
  calls: string[];
  /** Where each provision / setOrigin pointed the tunnel, as "name@host". */
  origins: string[];
  launched: Array<ReturnType<typeof fakeProc>>;
  launchError: Error | null;
  setOriginError: Error | null;
} {
  const calls: string[] = [];
  const origins: string[] = [];
  const launched: Array<ReturnType<typeof fakeProc>> = [];
  const cf = {
    calls,
    origins,
    launched,
    launchError: null as Error | null,
    setOriginError: null as Error | null,
    async provision(spec) {
      calls.push(`provision:${spec.name}`);
      origins.push(`${spec.name}@${spec.originHost}`);
      return { tunnelId: spec.tunnelId ?? `tid-${spec.name}`, connectorToken: spec.connectorToken ?? `tok-${spec.name}` };
    },
    async setOrigin(spec) {
      calls.push(`setOrigin:${spec.name}`);
      if (cf.setOriginError) throw cf.setOriginError;
      origins.push(`${spec.name}@${spec.originHost}`);
    },
    async deprovision(name) {
      calls.push(`deprovision:${name}`);
      return [];
    },
    async launch() {
      if (cf.launchError) throw cf.launchError;
      const proc = fakeProc(5000 + launched.length);
      launched.push(proc);
      return proc;
    },
  };
  return cf;
}

/** Loopback answers and `localhost` resolution the tests control; never touches the network. */
export function fakeOrigins(answers: LoopbackSet = { v4: false, v6: false }, localhost: LoopbackSet = { v4: true, v6: true }): OriginOps & {
  answers: LoopbackSet;
  localhost: LoopbackSet;
  probes: number;
} {
  const o = {
    answers,
    localhost,
    probes: 0,
    async probe() { o.probes++; return { ...o.answers }; },
    async resolveLocalhost() { return { ...o.localhost }; },
  };
  return o;
}
