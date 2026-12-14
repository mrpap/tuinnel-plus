import Table from 'cli-table3';
import { readConfig } from '../config/store.js';
import { logger } from '../utils/logger.js';
import { byDisplayName } from '../utils/tunnel-order.js';

export async function listCommand(options: { json?: boolean }): Promise<void> {
  const config = readConfig();

  if (!config || Object.keys(config.tunnels).length === 0) {
    if (options.json) {
      process.stdout.write('[]\n');
      return;
    }
    logger.info('No tunnels configured. Run `tuinnel-plus add <port>` or `tuinnel-plus up <port>`.');
    return;
  }

  const tunnels = Object.entries(config.tunnels)
    .map(([name, tunnel]) => ({ name, config: tunnel }))
    .sort(byDisplayName)
    .map(({ name, config: tunnel }) => ({
      name,
      label: tunnel.label ?? null,
      port: tunnel.port,
      hostname: `${tunnel.subdomain}.${tunnel.zone}`,
      protocol: tunnel.protocol,
    }));

  if (options.json) {
    process.stdout.write(JSON.stringify(tunnels, null, 2) + '\n');
    return;
  }

  const table = new Table({
    head: ['Name', 'Display name', 'Port', 'Hostname', 'Protocol'],
    style: { head: ['cyan'] },
  });

  for (const t of tunnels) {
    table.push([t.name, t.label ?? '', String(t.port), t.hostname, t.protocol]);
  }

  console.log(table.toString());
}
