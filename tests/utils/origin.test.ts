import { describe, test, expect, afterEach } from 'bun:test';
import { createServer, type Server } from 'net';
import {
  chooseOriginHost,
  isAnswering,
  probeOrigin,
  localhostFamilies,
} from '../../src/utils/origin.js';

const both = { v4: true, v6: true };
const v4only = { v4: true, v6: false };
const v6only = { v4: false, v6: true };
const none = { v4: false, v6: false };

describe('chooseOriginHost', () => {
  test('uses localhost when nothing answers, so the tunnel finds the service whenever it starts', () => {
    expect(chooseOriginHost(none, both)).toBe('localhost');
    expect(chooseOriginHost(none, v4only)).toBe('localhost');
  });

  test('uses localhost when localhost reaches the service on its one address', () => {
    expect(chooseOriginHost(v6only, both)).toBe('localhost');
    expect(chooseOriginHost(v4only, both)).toBe('localhost');
    expect(chooseOriginHost(v4only, v4only)).toBe('localhost');
  });

  test('pins 127.0.0.1 when both addresses answer, which may be two different programs', () => {
    expect(chooseOriginHost(both, both)).toBe('127.0.0.1');
    expect(chooseOriginHost(both, v4only)).toBe('127.0.0.1');
  });

  test('uses the exact address when the service answers only where localhost does not point', () => {
    expect(chooseOriginHost(v6only, v4only)).toBe('[::1]');
    expect(chooseOriginHost(v4only, v6only)).toBe('127.0.0.1');
  });

  test('never uses localhost when localhost does not resolve to a loopback address', () => {
    expect(chooseOriginHost(none, none)).toBe('127.0.0.1');
    expect(chooseOriginHost(v4only, none)).toBe('127.0.0.1');
    expect(chooseOriginHost(both, none)).toBe('127.0.0.1');
    expect(chooseOriginHost(v6only, none)).toBe('[::1]');
  });

  test('isAnswering is true when either address answers', () => {
    expect(isAnswering(none)).toBe(false);
    expect(isAnswering(v4only)).toBe(true);
    expect(isAnswering(v6only)).toBe(true);
  });
});

describe('probeOrigin', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())).then(() => { server = null; }));

  const listen = (host: string) => new Promise<number>((resolve, reject) => {
    server = createServer((s) => s.destroy());
    server.once('error', reject);
    server.listen(0, host, () => resolve((server!.address() as { port: number }).port));
  });

  test('sees a service listening on 127.0.0.1 only', async () => {
    const port = await listen('127.0.0.1');
    expect(await probeOrigin(port)).toEqual({ v4: true, v6: false });
  });

  test('sees a service listening on ::1 only', async () => {
    let port: number;
    try {
      port = await listen('::1');
    } catch {
      return; // no IPv6 loopback on this machine
    }
    expect(await probeOrigin(port)).toEqual({ v4: false, v6: true });
  });

  test('reports nothing for a closed port', async () => {
    const port = await listen('127.0.0.1');
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    expect(await probeOrigin(port)).toEqual(none);
  });
});

describe('localhostFamilies', () => {
  test('reads which families localhost resolves to', async () => {
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
    expect(await localhostFamilies(lookup)).toEqual(both);
    expect(await localhostFamilies(async () => [{ address: '127.0.0.1', family: 4 }])).toEqual(v4only);
  });

  test('reports neither family when the lookup fails', async () => {
    expect(await localhostFamilies(async () => { throw new Error('ENOTFOUND'); })).toEqual(none);
  });
});
