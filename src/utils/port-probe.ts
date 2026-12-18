import { createConnection } from 'net';

export function probePort(
  port: number,
  host: string = '127.0.0.1',
  timeout: number = 2000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host, timeout });

    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });

    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}
