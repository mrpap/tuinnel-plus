import { EventEmitter } from 'events';
import type { TunnelConfig } from '../config/schema.js';
import type { TunnelRuntime, TunnelState } from '../types.js';
import type { CloudflaredProcess } from '../cloudflared/process.js';
import { spawnCloudflared } from '../cloudflared/process.js';
import { ensureBinary } from '../cloudflared/binary.js';
import { writePid, removePid } from '../cloudflared/pid.js';
import {
  createOrGetTunnel,
  updateIngress,
  createOrVerifyDns,
  deleteTunnelResources,
} from '../cloudflare/tunnel-manager.js';
import {
  discoverAccountId,
  getAllZones,
} from '../cloudflare/api.js';
import { fileStore, type ConfigStore } from '../config/store.js';
import { parseLogLine, extractRegistration, extractMetricsAddr } from '../cloudflared/log-parser.js';
import type { ConnectionEvent } from '../types.js';
import { logger } from '../utils/logger.js';
import { normalizeLabel } from '../utils/validation.js';
import {
  chooseOriginHost,
  isAnswering,
  localhostFamilies,
  probeOrigin,
  type LoopbackSet,
  type OriginHost,
} from '../utils/origin.js';

const MAX_EVENTS = 1000;

/**
 * How often the background service checks each running tunnel's local service: often while nothing
 * answers, so a service that comes up is picked up quickly, and less often once it answers, so the
 * service isn't sent a stream of empty connections (TLS servers log each one).
 */
export interface OriginCheckIntervals {
  silentMs: number;
  answeringMs: number;
}

export const ORIGIN_CHECK_INTERVALS: OriginCheckIntervals = { silentMs: 5000, answeringMs: 15000 };

export interface TunnelServiceEvents {
  stateChange: { name: string; state: TunnelState; tunnel: TunnelRuntime };
  tunnelAdded: { name: string; tunnel: TunnelRuntime };
  tunnelRemoved: { name: string };
}

/** Pid-file operations, injectable so tests never touch the real pid file. */
export interface PidOps {
  write(name: string, pid: number): void;
  remove(name: string): void;
}

const filePids: PidOps = { write: writePid, remove: removePid };

export interface ProvisionSpec {
  name: string;
  subdomain: string;
  zone: string;
  port: number;
  protocol: 'http' | 'https';
  tunnelId?: string | null;
  connectorToken?: string | null;
  /** Where the ingress rule sends traffic on this machine. */
  originHost: OriginHost;
}

/** Everything that talks to Cloudflare or spawns cloudflared, injectable for tests. */
export interface CloudflareOps {
  /**
   * Make sure the Cloudflare tunnel, its ingress rule and its DNS record exist.
   * With `strictZone`, an unknown zone fails before anything is created;
   * otherwise it only skips the DNS record.
   */
  provision(
    spec: ProvisionSpec,
    token: string,
    opts: { strictZone: boolean; signal?: AbortSignal },
  ): Promise<{ tunnelId: string; connectorToken: string }>;
  /** Delete the tunnel and its DNS record. Returns problems instead of throwing. */
  deprovision(name: string, target: { subdomain: string; zone: string }, token: string, tunnelId: string | null): Promise<string[]>;
  /** Start cloudflared; with an aborted signal it doesn't. */
  launch(connectorToken: string, signal?: AbortSignal): Promise<CloudflaredProcess>;
  /** Point an existing tunnel's ingress rule at `spec.originHost`, leaving everything else alone. */
  setOrigin(spec: ProvisionSpec & { tunnelId: string }, token: string, signal?: AbortSignal): Promise<void>;
}

/** How the service looks at the local side of a tunnel, injectable for tests. */
export interface OriginOps {
  /** Which loopback addresses accept a connection on the port. */
  probe(port: number): Promise<LoopbackSet>;
  /** Which loopback addresses `localhost` resolves to on this machine. */
  resolveLocalhost(): Promise<LoopbackSet>;
}

const loopbackOrigins: OriginOps = {
  probe: (port) => probeOrigin(port),
  resolveLocalhost: () => localhostFamilies(),
};

export const cloudflareOps: CloudflareOps = {
  async provision(spec, token, { strictZone, signal }) {
    const accountId = await discoverAccountId(token);
    const hostname = `${spec.subdomain}.${spec.zone}`;

    const zones = await getAllZones(token);
    const zoneObj = zones.find((z) => z.name === spec.zone);
    if (!zoneObj && strictZone) {
      throw new Error(
        `Zone "${spec.zone}" not found in your Cloudflare account.\n` +
        `Available zones: ${zones.map((z) => z.name).join(', ') || '(none)'}`,
      );
    }

    let { tunnelId, connectorToken } = spec;
    if (!tunnelId || !connectorToken) {
      ({ tunnelId, connectorToken } = await createOrGetTunnel(accountId, spec.name, token));
    }

    // Always rewrite the ingress rule, to correct any drift
    signal?.throwIfAborted();
    await updateIngress(accountId, tunnelId, hostname, spec.port, spec.protocol, token, spec.originHost, signal);

    signal?.throwIfAborted();
    if (zoneObj) {
      await createOrVerifyDns(zoneObj.id, hostname, tunnelId, token);
    } else {
      logger.warn(`Zone "${spec.zone}" not found — DNS record may be missing`);
    }
    return { tunnelId, connectorToken };
  },

  async deprovision(name, target, token, tunnelId) {
    const result = await deleteTunnelResources(name, target, token, tunnelId);
    return result.warnings;
  },

  async launch(connectorToken, signal) {
    const binary = await ensureBinary();
    signal?.throwIfAborted();
    return spawnCloudflared(binary, connectorToken);
  },

  async setOrigin(spec, token, signal) {
    const accountId = await discoverAccountId(token);
    await updateIngress(accountId, spec.tunnelId, `${spec.subdomain}.${spec.zone}`, spec.port, spec.protocol, token, spec.originHost, signal);
  },
};

/** Settle with `promise`, or reject as soon as `signal` aborts (the promise itself keeps running). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** Thrown by delete() when the tunnel was removed locally but Cloudflare cleanup was incomplete. */
export class PartialDeleteError extends Error {
  constructor(public readonly tunnelName: string, public readonly warnings: string[]) {
    super(
      `Removed "${tunnelName}", but some Cloudflare resources may remain: ${warnings.join('; ')}. ` +
      `Run \`tuinnel-plus purge\` to retry.`,
    );
    this.name = 'PartialDeleteError';
  }
}

export interface CreateOptions {
  port: number;
  subdomain: string;
  zone: string;
  protocol?: 'http' | 'https';
  /** Display name; blank means none. */
  label?: string;
}

/** What update() can change. */
export type TunnelChanges = Partial<Pick<CreateOptions, 'port' | 'subdomain' | 'zone' | 'protocol' | 'label'>>;

/** The config with its label set from user input, or without one when blank. */
function withLabel(config: TunnelConfig, label: string): TunnelConfig {
  const { label: _old, ...rest } = config;
  const normalized = normalizeLabel(label);
  return normalized ? { ...rest, label: normalized } : rest;
}

function makeRuntime(name: string, config: TunnelConfig): TunnelRuntime {
  return {
    name,
    config,
    state: 'stopped',
    pid: null,
    tunnelId: config.tunnelId ?? null,
    publicUrl: `https://${config.subdomain}.${config.zone}`,
    connectorToken: null,
    metricsPort: null,
    connectedAt: 0,
    lastError: null,
    connections: [],
    origin: null,
    originHost: null,
  };
}

export class TunnelService extends EventEmitter {
  private tunnels = new Map<string, TunnelRuntime>();
  /** Names being recreated by update(): their config entry is stale until create() replaces it. */
  private recreating = new Set<string>();
  private processes = new Map<string, CloudflaredProcess>();
  /** Starts under way: a second start joins the first; stop, delete and shutdown cancel them. */
  private starts = new Map<string, { done: Promise<void>; abort: AbortController }>();
  /** Set by shutdown(), after which no tunnel starts. */
  private shuttingDown = false;
  /**
   * Cloudflare provisioning still running for a start, cancelled or not. Cleanup waits for it, or it
   * could recreate the tunnel just deleted.
   */
  private provisioning = new Map<string, Promise<unknown>>();
  /** Tunnels being stopped on purpose, so their exit isn't reported as an error. */
  private stopping = new Set<string>();
  private token: string;
  private store: ConfigStore;
  private pids: PidOps;
  private cf: CloudflareOps;
  private origins: OriginOps;
  private originTimer: ReturnType<typeof setInterval> | null = null;
  private checkingOrigins = false;
  /** When each running tunnel is next due a check by the monitor. */
  private nextOriginCheck = new Map<string, number>();
  /**
   * Ingress writes made by the monitor, per tunnel. start() and Cloudflare cleanup cancel them and
   * wait for them to settle, so a slow write can never land after, and overwrite, what a restart wrote.
   */
  private originWrites = new Map<string, { done: Promise<void>; abort: AbortController }>();
  /** Tunnels whose last re-point failed, so the failure is logged once rather than every check. */
  private originFailures = new Set<string>();

  constructor(
    token: string,
    store: ConfigStore = fileStore,
    pids: PidOps = filePids,
    cf: CloudflareOps = cloudflareOps,
    origins: OriginOps = loopbackOrigins,
  ) {
    super();
    this.token = token;
    this.store = store;
    this.pids = pids;
    this.cf = cf;
    this.origins = origins;
  }

  setToken(token: string): void {
    this.token = token;
  }

  // -- Query --

  getAll(): Map<string, TunnelRuntime> {
    return new Map(this.tunnels);
  }

  get(name: string): TunnelRuntime | undefined {
    return this.tunnels.get(name);
  }

  // -- Lifecycle --

  async create(opts: CreateOptions): Promise<string> {
    const { port, subdomain, zone, protocol = 'http' } = opts;
    const name = subdomain; // Use subdomain as tunnel name
    const config = withLabel({ port, subdomain, zone, protocol, lastState: 'stopped' }, opts.label ?? '');

    if (this.tunnels.has(name)) {
      throw new Error(`Tunnel "${name}" already exists`);
    }
    if (!this.token) {
      throw new Error('No Cloudflare API token configured. Run `tuinnel-plus init` first.');
    }

    const runtime = makeRuntime(name, config);
    this.setState(name, runtime, 'creating');

    try {
      const { tunnelId, connectorToken } = await this.cf.provision(
        { name, subdomain, zone, port, protocol, originHost: await this.chooseOrigin(port) }, this.token, { strictZone: true },
      );
      runtime.tunnelId = tunnelId;
      runtime.connectorToken = connectorToken;

      // Save to config
      config.tunnelId = tunnelId;
      this.persistTunnel(name, config);

      this.tunnels.set(name, runtime);
      this.setState(name, runtime, 'stopped');
      this.emit('tunnelAdded', { name, tunnel: runtime });

      return name;
    } catch (err) {
      this.tunnels.delete(name);
      throw err;
    }
  }

  async update(name: string, changes: TunnelChanges): Promise<void> {
    const runtime = this.tunnels.get(name);
    if (!runtime) {
      throw new Error(`Tunnel "${name}" not found`);
    }

    const needsRecreate = (changes.subdomain && changes.subdomain !== runtime.config.subdomain) ||
      (changes.zone && changes.zone !== runtime.config.zone);

    // Update config fields
    const { label, ...fields } = changes;
    let updatedConfig: TunnelConfig = { ...runtime.config, ...fields };
    if (label !== undefined) updatedConfig = withLabel(updatedConfig, label);

    if (needsRecreate) {
      const newName = updatedConfig.subdomain;
      if (newName !== name && this.tunnels.has(newName)) {
        throw new Error(`Tunnel "${newName}" already exists`);
      }

      // Stop, delete CF resources, recreate
      const wasRunning = runtime.state === 'connected' || runtime.state === 'connecting';
      if (this.isActive(name)) {
        await this.stop(name);
      }
      await this.deleteCloudflareResources(name, runtime);
      this.recreating.add(name);
      try {
        this.tunnels.delete(name);
        if (newName !== name) {
          this.removeTunnelFromConfig(name);
          this.emit('tunnelRemoved', { name });
        }

        await this.create({
          port: updatedConfig.port,
          subdomain: updatedConfig.subdomain,
          zone: updatedConfig.zone,
          protocol: updatedConfig.protocol,
          label: updatedConfig.label,
        });
      } finally {
        this.recreating.delete(name);
      }

      if (wasRunning) {
        await this.start(newName);
      }
    } else {
      // Simple config update (port, protocol or label change)
      const needsRestart = updatedConfig.port !== runtime.config.port || updatedConfig.protocol !== runtime.config.protocol;
      runtime.config = updatedConfig;
      this.persistTunnel(name, updatedConfig);

      // A running tunnel restarts to pick up a new port or protocol; a label needs no restart
      if (needsRestart && this.isActive(name)) {
        await this.restart(name);
      } else {
        this.emit('stateChange', { name, state: runtime.state, tunnel: runtime });
      }
    }
  }

  async delete(name: string): Promise<void> {
    const runtime = this.tunnels.get(name);
    if (!runtime) {
      throw new Error(`Tunnel "${name}" not found`);
    }

    // Stop the process, or cancel the start, so no cloudflared outlives the tunnel
    if (this.isActive(name)) {
      await this.stop(name);
    }

    // Delete CF resources (best-effort — collect any problems rather than abort)
    const warnings = await this.deleteCloudflareResources(name, runtime);

    // Remove locally regardless: the user asked for it gone, and leaving a
    // half-deleted entry behind would be worse than a Cloudflare orphan.
    this.removeTunnelFromConfig(name);
    this.tunnels.delete(name);
    this.emit('tunnelRemoved', { name });

    // Surface incomplete Cloudflare cleanup so orphans aren't silent.
    if (warnings.length > 0) {
      throw new PartialDeleteError(name, warnings);
    }
  }

  /**
   * Start a tunnel. A start while one is under way joins it, rather than launching a second cloudflared.
   * A start cancelled by stop(), delete() or shutdown() resolves without starting anything.
   */
  async start(name: string): Promise<void> {
    if (this.shuttingDown) throw new Error('The service is shutting down');
    const inFlight = this.starts.get(name);
    if (inFlight) return inFlight.done;
    const abort = new AbortController();
    const done = this.startProcess(name, abort.signal).finally(() => {
      if (this.starts.get(name)?.abort === abort) this.starts.delete(name);
    });
    this.starts.set(name, { done, abort });
    return done;
  }

  /** Cancel a start under way and wait until it has let go; a cloudflared it already launched is stopped. */
  private async cancelStart(name: string): Promise<void> {
    const start = this.starts.get(name);
    if (!start) return;
    start.abort.abort();
    await start.done.catch(() => {});
  }

  private async startProcess(name: string, signal: AbortSignal): Promise<void> {
    const runtime = this.tunnels.get(name);
    if (!runtime) {
      throw new Error(`Tunnel "${name}" not found`);
    }

    if (this.processes.has(name)) {
      throw new Error(`Tunnel "${name}" is already running`);
    }

    runtime.lastError = null;
    this.setState(name, runtime, 'connecting');

    try {
      await this.cancelOriginWrite(name);
      // A cancelled start's Cloudflare calls may still be running: two creates for one name could race
      await untilAborted(this.provisioning.get(name) ?? Promise.resolve(), signal);
      const answers = await untilAborted(this.origins.probe(runtime.config.port), signal);
      const originHost = chooseOriginHost(answers, await untilAborted(this.origins.resolveLocalhost(), signal));
      const provisioned = this.cf.provision(
        { name, ...runtime.config, tunnelId: runtime.tunnelId, connectorToken: runtime.connectorToken, originHost },
        this.token,
        { strictZone: false, signal },
      );
      const settled = provisioned.catch(() => {}).finally(() => {
        if (this.provisioning.get(name) === settled) this.provisioning.delete(name);
      });
      this.provisioning.set(name, settled);
      const { tunnelId, connectorToken } = await untilAborted(provisioned, signal);
      runtime.tunnelId = tunnelId;
      runtime.connectorToken = connectorToken;
      runtime.originHost = originHost;
      runtime.origin = isAnswering(answers) ? 'answering' : 'silent';
      this.originFailures.delete(name);

      const launching = this.cf.launch(connectorToken, signal);
      let proc: CloudflaredProcess;
      try {
        proc = await untilAborted(launching, signal);
      } catch (err) {
        // Cancelled while cloudflared was being launched: stop it if it comes up anyway
        if (signal.aborted) launching.then((p) => p.kill(), () => {});
        throw err;
      }
      this.processes.set(name, proc);

      if (proc.pid) {
        this.pids.write(name, proc.pid);
        runtime.pid = proc.pid;
      }

      this.wireProcess(name, proc, runtime);

      // Update persisted state
      this.persistTunnelState(name, 'running');
    } catch (err) {
      runtime.origin = null;
      runtime.originHost = null;
      if (signal.aborted) {
        // Cancelled on purpose: not a failure. Whoever cancelled decides what happens next.
        if (this.tunnels.get(name) === runtime && runtime.state === 'connecting') this.setState(name, runtime, 'stopped');
        return;
      }
      runtime.lastError = err instanceof Error ? err.message : String(err);
      this.setState(name, runtime, 'error');
      throw err;
    }
  }

  async stop(name: string): Promise<void> {
    await this.stopProcess(name, { persist: true });
  }

  /**
   * Kill a tunnel's process. `persist: false` leaves the saved lastState alone,
   * for shutdown() and restart().
   */
  private async stopProcess(name: string, opts: { persist: boolean }): Promise<void> {
    const runtime = this.tunnels.get(name);
    if (!runtime) {
      throw new Error(`Tunnel "${name}" not found`);
    }

    // A start under way would launch its process after this returns: cancel it first
    await this.cancelStart(name);

    const proc = this.processes.get(name);
    if (!proc) {
      this.setState(name, runtime, 'stopped');
      if (opts.persist) this.persistTunnelState(name, 'stopped');
      return;
    }

    this.stopping.add(name);
    try {
      await proc.kill();
    } finally {
      this.stopping.delete(name);
    }
    this.processes.delete(name);
    this.pids.remove(name);
    runtime.pid = null;
    runtime.metricsPort = null;
    runtime.connectedAt = 0;
    runtime.origin = null;
    runtime.originHost = null;
    this.nextOriginCheck.delete(name);
    this.setState(name, runtime, 'stopped');
    if (opts.persist) this.persistTunnelState(name, 'stopped');
  }

  async restart(name: string): Promise<void> {
    const runtime = this.tunnels.get(name);
    if (!runtime) {
      throw new Error(`Tunnel "${name}" not found`);
    }

    this.setState(name, runtime, 'restarting');
    // A restart isn't a user stop: if start fails, auto-start should still retry it
    await this.stopProcess(name, { persist: false });
    await this.start(name);
  }

  // -- Batch operations --

  /**
   * Pick up tunnels in the config file that aren't loaded yet. Read-only for the file; tunnels
   * already loaded are left as they are. Announces and returns the new ones.
   */
  loadFromConfig(): string[] {
    const config = this.store.read();
    if (!config) return [];

    const added: string[] = [];
    for (const [name, tunnelConfig] of Object.entries(config.tunnels)) {
      if (!this.tunnels.has(name) && !this.recreating.has(name)) {
        const runtime = makeRuntime(name, tunnelConfig);
        this.tunnels.set(name, runtime);
        added.push(name);
        this.emit('tunnelAdded', { name, tunnel: runtime });
      }
    }
    return added;
  }

  /** Start every tunnel whose lastState is running and isn't up. Returns the ones that failed. */
  async autoStart(): Promise<string[]> {
    const failed: string[] = [];
    for (const [name, runtime] of this.tunnels) {
      if (runtime.config.lastState === 'running' && !this.processes.has(name)) {
        if (this.shuttingDown) break;
        try {
          await this.start(name);
        } catch (err) {
          if (this.shuttingDown) break;
          const msg = err instanceof Error ? err.message : String(err);
          logger.warn(`Failed to auto-start tunnel "${name}": ${msg}`);
          failed.push(name);
        }
      }
    }
    return failed;
  }

  /**
   * Stop every process without touching lastState: it records user intent
   * (written by start/stop), so a daemon restart brings the same tunnels back —
   * including ones that happened to be down at shutdown.
   */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.stopOriginMonitor();
    // Starts under way would launch processes nobody stops: cancel them first
    await Promise.allSettled([...this.starts.keys()].map((name) => this.cancelStart(name)));
    const stopPromises: Promise<void>[] = [];
    for (const name of this.processes.keys()) {
      stopPromises.push(this.stopProcess(name, { persist: false }));
    }
    await Promise.allSettled(stopPromises);
  }

  // -- Origin monitor --

  /**
   * Check every running tunnel's local service on an interval, so the dashboard shows when nothing
   * answers and a tunnel follows a service that comes up where its current target can't reach.
   */
  startOriginMonitor(intervals: OriginCheckIntervals = ORIGIN_CHECK_INTERVALS): void {
    this.stopOriginMonitor();
    const tickMs = Math.min(intervals.silentMs, intervals.answeringMs);
    this.originTimer = setInterval(() => { void this.checkDueOrigins(Date.now(), intervals); }, tickMs);
    this.originTimer.unref?.();
  }

  stopOriginMonitor(): void {
    if (this.originTimer) clearInterval(this.originTimer);
    this.originTimer = null;
  }

  /** Check every running tunnel now. */
  async checkOrigins(): Promise<void> {
    await this.runOriginChecks(() => true, () => {});
  }

  /** Check the running tunnels that are due, and schedule each one's next check by what it found. */
  async checkDueOrigins(now: number, intervals: OriginCheckIntervals = ORIGIN_CHECK_INTERVALS): Promise<void> {
    await this.runOriginChecks(
      (name) => now >= (this.nextOriginCheck.get(name) ?? 0),
      (name, origin) => this.nextOriginCheck.set(name, now + (origin === 'silent' ? intervals.silentMs : intervals.answeringMs)),
    );
  }

  /** One pass. A pass that starts while another runs does nothing; re-points run outside the pass. */
  private async runOriginChecks(
    due: (name: string) => boolean,
    checked: (name: string, origin: 'answering' | 'silent') => void,
  ): Promise<void> {
    if (this.checkingOrigins) return;
    this.checkingOrigins = true;
    try {
      const running = [...this.processes].filter(([name]) => due(name));
      if (running.length === 0) return;
      const localhost = await this.origins.resolveLocalhost();
      await Promise.all(running.map(async ([name, proc]) => {
        const origin = await this.checkOrigin(name, proc, localhost);
        if (origin) checked(name, origin);
      }));
    } catch (err) {
      logger.warn(`Checking local services failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.checkingOrigins = false;
    }
  }

  /** Probe one tunnel's port and record what answers. Returns the result, or null if it no longer applies. */
  private async checkOrigin(
    name: string,
    proc: CloudflaredProcess,
    localhost: LoopbackSet,
  ): Promise<'answering' | 'silent' | null> {
    const runtime = this.tunnels.get(name);
    if (!runtime) return null;
    const config = runtime.config;
    const answers = await this.origins.probe(config.port);
    // The tunnel was stopped, restarted or reconfigured meanwhile: this result describes the old one
    if (this.processes.get(name) !== proc || runtime.config.port !== config.port) return null;

    const origin = isAnswering(answers) ? 'answering' : 'silent';
    if (origin !== runtime.origin) {
      runtime.origin = origin;
      this.emit('stateChange', { name, state: runtime.state, tunnel: runtime });
    }

    // Only a service that answers says where to send traffic; one that stopped may come back anywhere
    const originHost = chooseOriginHost(answers, localhost);
    const settled = runtime.config === config && !this.stopping.has(name) && runtime.state !== 'restarting';
    if (origin === 'answering' && originHost === runtime.originHost) this.originFailures.delete(name);
    if (origin === 'answering' && settled && originHost !== runtime.originHost && runtime.tunnelId && !this.originWrites.has(name)) {
      const abort = new AbortController();
      const done = this.pointAt(name, proc, runtime, config, runtime.tunnelId, originHost, abort.signal)
        .finally(() => this.originWrites.delete(name));
      this.originWrites.set(name, { done, abort });
    }
    return origin;
  }

  /** Point a running tunnel's ingress at `originHost`. Never throws: a failure is logged once and retried next check. */
  private async pointAt(
    name: string,
    proc: CloudflaredProcess,
    runtime: TunnelRuntime,
    config: TunnelConfig,
    tunnelId: string,
    originHost: OriginHost,
    signal: AbortSignal,
  ): Promise<void> {
    const port = config.port;
    const current = () => this.processes.get(name) === proc && runtime.config === config;
    try {
      await this.cf.setOrigin(
        { name, ...config, tunnelId, connectorToken: runtime.connectorToken, originHost },
        this.token,
        signal,
      );
    } catch (err) {
      if (signal.aborted || !current() || this.originFailures.has(name)) return;
      this.originFailures.add(name);
      const msg = `Could not point the tunnel at ${originHost}:${port}, where the local service answers: ` +
        `${err instanceof Error ? err.message : String(err)}. Retrying.`;
      logger.warn(`${name}: ${msg}`);
      this.addEvent(name, runtime, 'WRN', msg);
      return;
    }
    // A restart waits for this write and then writes its own target, which then stands
    if (!current()) return;
    this.originFailures.delete(name);
    runtime.originHost = originHost;
    this.addEvent(name, runtime, 'INF', `Local service answers on ${originHost}:${port}; the tunnel now sends traffic there`);
  }

  // -- Private helpers --

  /** Running, or on its way there. */
  private isActive(name: string): boolean {
    return this.processes.has(name) || this.starts.has(name);
  }

  /**
   * Cancel a monitor write still in flight and wait until it has settled, so it can't land after,
   * and overwrite, what the caller writes next. The caller rewrites the ingress anyway.
   */
  private async cancelOriginWrite(name: string): Promise<void> {
    const write = this.originWrites.get(name);
    if (!write) return;
    write.abort.abort();
    await write.done;
  }

  private async chooseOrigin(port: number): Promise<OriginHost> {
    const [answers, localhost] = await Promise.all([this.origins.probe(port), this.origins.resolveLocalhost()]);
    return chooseOriginHost(answers, localhost);
  }

  private addEvent(name: string, runtime: TunnelRuntime, level: ConnectionEvent['level'], message: string): void {
    runtime.connections.push({ timestamp: new Date(), level, message });
    if (runtime.connections.length > MAX_EVENTS) runtime.connections.shift();
    this.emit('stateChange', { name, state: runtime.state, tunnel: runtime });
  }


  private wireProcess(name: string, proc: CloudflaredProcess, runtime: TunnelRuntime): void {
    // Exit handler
    proc.child.once('exit', (code) => {
      this.processes.delete(name);
      this.pids.remove(name);
      runtime.pid = null;
      runtime.origin = null;
      runtime.originHost = null;
      this.nextOriginCheck.delete(name);
      if (runtime.state !== 'stopped' && !this.stopping.has(name)) {
        if (code !== 0) {
          runtime.lastError = `cloudflared exited with code ${code}`;
        }
        this.setState(name, runtime, code === 0 ? 'disconnected' : 'error');
      }
    });

    // Stderr parser for metrics port, connection state, and log events
    proc.onStderr((line) => {
      const addr = extractMetricsAddr(line);
      if (addr) {
        const port = parseInt(addr.split(':')[1], 10);
        if (!isNaN(port)) runtime.metricsPort = port;
      }

      const parsed = parseLogLine(line);
      if (parsed) {
        const reg = extractRegistration(line);
        const event: ConnectionEvent = {
          timestamp: parsed.timestamp,
          level: parsed.level,
          message: parsed.message,
          ...(reg && {
            connIndex: reg.connIndex,
            connectionId: reg.connectionId,
            location: reg.location,
            edgeIp: reg.edgeIp,
            protocol: reg.protocol,
          }),
        };
        runtime.connections.push(event);
        if (runtime.connections.length > MAX_EVENTS) {
          runtime.connections.shift();
        }
        this.emit('stateChange', { name, state: runtime.state, tunnel: runtime });

        if (reg) {
          this.setState(name, runtime, 'connected');
          runtime.connectedAt = Date.now();
        }
      }
    });
  }

  private setState(name: string, runtime: TunnelRuntime, state: TunnelState): void {
    runtime.state = state;
    this.emit('stateChange', { name, state, tunnel: runtime });
  }

  private persistTunnel(name: string, tunnelConfig: TunnelConfig): void {
    const config = this.store.read() ?? { version: 1 as const, tunnels: {} };
    config.tunnels[name] = tunnelConfig;
    this.store.write(config);
  }

  private persistTunnelState(name: string, lastState: 'running' | 'stopped'): void {
    // Keep memory in step too: a later config save (a label change, say) writes it back
    const runtime = this.tunnels.get(name);
    if (runtime) runtime.config = { ...runtime.config, lastState };
    const config = this.store.read();
    if (!config || !config.tunnels[name]) return;
    config.tunnels[name] = { ...config.tunnels[name], lastState };
    this.store.write(config);
  }

  private removeTunnelFromConfig(name: string): void {
    const config = this.store.read();
    if (!config) return;
    delete config.tunnels[name];
    this.store.write(config);
  }

  private async deleteCloudflareResources(name: string, runtime: TunnelRuntime): Promise<string[]> {
    await this.cancelOriginWrite(name);
    await this.provisioning.get(name);
    const warnings = await this.cf.deprovision(
      name,
      { subdomain: runtime.config.subdomain, zone: runtime.config.zone },
      this.token,
      runtime.tunnelId,
    );
    for (const w of warnings) {
      logger.warn(w);
    }
    return warnings;
  }
}
