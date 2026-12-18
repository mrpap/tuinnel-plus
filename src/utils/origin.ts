import { lookup as dnsLookup } from 'dns/promises';
import { probePort } from './port-probe.js';

/** Which loopback addresses something answers on: 127.0.0.1 (v4) and ::1 (v6). */
export interface LoopbackSet {
  v4: boolean;
  v6: boolean;
}

/** Where a tunnel sends traffic on this machine, as written into its ingress rule. */
export type OriginHost = 'localhost' | '127.0.0.1' | '[::1]';

/** How long a loopback probe waits; refused connections return at once. */
const PROBE_TIMEOUT_MS = 1000;

/** Which loopback addresses accept a connection on the port. */
export async function probeOrigin(
  port: number,
  probe: (port: number, host: string, timeout: number) => Promise<boolean> = probePort,
): Promise<LoopbackSet> {
  const [v4, v6] = await Promise.all([
    probe(port, '127.0.0.1', PROBE_TIMEOUT_MS),
    probe(port, '::1', PROBE_TIMEOUT_MS),
  ]);
  return { v4, v6 };
}

type Lookup = (host: string, opts: { all: true }) => Promise<{ address: string; family: number }[]>;

/** Which loopback addresses `localhost` resolves to on this machine (neither if it doesn't resolve). */
export async function localhostFamilies(lookup: Lookup = dnsLookup as Lookup): Promise<LoopbackSet> {
  try {
    const addresses = (await lookup('localhost', { all: true })).map((a) => a.address);
    return { v4: addresses.includes('127.0.0.1'), v6: addresses.includes('::1') };
  } catch {
    return { v4: false, v6: false };
  }
}

export const isAnswering = (answers: LoopbackSet): boolean => answers.v4 || answers.v6;

/**
 * Where a tunnel should send traffic. `localhost` is preferred: cloudflared tries every address it
 * resolves to on each connection, so the tunnel reaches the service whenever it starts and on
 * whichever address. The exact address is used when the service answers where `localhost` doesn't
 * point (e.g. IPv6-only on a system whose `localhost` is IPv4 only), and 127.0.0.1 when both answer.
 */
export function chooseOriginHost(answers: LoopbackSet, localhost: LoopbackSet): OriginHost {
  // Both answering may be two different programs on the same port: keep IPv4, as tuinnel-plus always has
  if (answers.v4 && answers.v6) return '127.0.0.1';
  const reachable = (answers.v4 && localhost.v4) || (answers.v6 && localhost.v6);
  const usable = localhost.v4 || localhost.v6;
  if (usable && (reachable || !isAnswering(answers))) return 'localhost';
  return answers.v6 && !answers.v4 ? '[::1]' : '127.0.0.1';
}
