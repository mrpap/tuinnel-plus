import { describe, test, expect } from 'bun:test';
import { displayName, byDisplayName } from '../../src/utils/tunnel-order.js';

const t = (name: string, label?: string) => ({ name, config: { label } });

describe('tunnel order', () => {
  test('a tunnel shows its display name, or its name without one', () => {
    expect(displayName(t('api', 'Revolter API'))).toBe('Revolter API');
    expect(displayName(t('api'))).toBe('api');
    expect(displayName(t('api', '   '))).toBe('api');
  });

  test('tunnels sort by display name ignoring case, then by name', () => {
    const list = [t('web', 'revolter web'), t('api', 'Revolter API'), t('peggo'), t('b', 'Same'), t('a', 'same')];
    expect(list.sort(byDisplayName).map((x) => x.name)).toEqual(['peggo', 'api', 'web', 'a', 'b']);
  });
});
