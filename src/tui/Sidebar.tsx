import React, { useMemo } from 'react';
import { Box, Text } from 'ink';
import type { TunnelRuntime } from '../types.js';
import { getStateDisplay, shownState } from './state-display.js';
import { color } from './use-color.js';
import { byDisplayName, displayName } from '../utils/tunnel-order.js';

export interface SidebarProps {
  tunnels: TunnelRuntime[];
  selectedTunnel: string | null;
  focused: boolean;
  height?: number;
  searchQuery?: string | null;
  onSelect?: (name: string) => void;
}

/** Tunnel names in display order (by display name). Shared with App so the list and navigation agree. */
export function orderedTunnelNames(tunnels: Map<string, TunnelRuntime>): string[] {
  return [...tunnels.values()].sort(byDisplayName).map(t => t.name);
}

/**
 * Names, in display order, of the tunnels whose name or display name contains the query,
 * ignoring case. Shared with App so the search box, selection-follow, and navigation all
 * filter identically. A null/empty query matches everything.
 */
export function filterTunnelNames(tunnels: Map<string, TunnelRuntime>, query: string | null): string[] {
  const q = (query ?? '').trim().toLowerCase();
  const names = orderedTunnelNames(tunnels);
  if (!q) return names;
  return names.filter(n => n.toLowerCase().includes(q) || displayName(tunnels.get(n)!).toLowerCase().includes(q));
}

export function Sidebar({ tunnels, selectedTunnel, focused, height, searchQuery }: SidebarProps) {

  // Calculate visible window for scrolling
  const selectedIndex = tunnels.findIndex(t => t.name === selectedTunnel);
  const headerLines = 1; // "TUNNELS" header
  const borderLines = 2; // top + bottom border
  const maxVisible = height ? Math.max(1, height - headerLines - borderLines) : tunnels.length;

  const { startIndex, endIndex, hasMore, hasLess } = useMemo(() => {
    if (tunnels.length <= maxVisible) {
      return {
        startIndex: 0,
        endIndex: tunnels.length,
        hasMore: false,
        hasLess: false,
      };
    }

    // Reserve 1 line each for scroll indicators when needed
    const effectiveVisible = maxVisible;
    let start = 0;
    const idx = Math.max(0, selectedIndex);

    // Center the selected item in the visible window
    start = Math.max(0, idx - Math.floor(effectiveVisible / 2));
    const end = Math.min(tunnels.length, start + effectiveVisible);
    // Adjust start if we hit the bottom
    start = Math.max(0, end - effectiveVisible);

    return {
      startIndex: start,
      endIndex: end,
      hasMore: end < tunnels.length,
      hasLess: start > 0,
    };
  }, [tunnels.length, selectedIndex, maxVisible]);

  const visibleTunnels = tunnels.slice(startIndex, endIndex);

  return (
    <Box
      flexDirection="column"
      width={24}
      borderStyle="single"
      borderColor={color(focused ? 'cyan' : 'gray')}
    >
      <Text bold color={color(focused ? 'cyan' : undefined)}>
        {' '}TUNNELS
      </Text>
      {searchQuery != null && (
        <Text color={color('cyan')}>{' '}Search: {searchQuery || '…'}</Text>
      )}
      {hasLess && (
        <Text dimColor>{' '}{'\u2191'} more</Text>
      )}
      {visibleTunnels.map(tunnel => {
        const isSelected = tunnel.name === selectedTunnel;
        const { symbol, color: stateColor } = getStateDisplay(shownState(tunnel));
        const portStr = `:${tunnel.config.port}`;
        // Compact: one line per tunnel — symbol + display name + port
        const shown = displayName(tunnel);
        const nameDisplay = shown.length > 12
          ? shown.substring(0, 11) + '\u2026'
          : shown;

        return (
          <Text
            key={tunnel.name}
            backgroundColor={isSelected ? 'gray' : undefined}
            bold={isSelected}
          >
            {' '}
            <Text color={color(stateColor)}>{symbol}</Text>
            {' '}{nameDisplay}
            <Text dimColor> {portStr}</Text>
          </Text>
        );
      })}
      {hasMore && (
        <Text dimColor>{' '}{'\u2193'} more</Text>
      )}
      {tunnels.length === 0 && (
        <Text dimColor> {searchQuery != null ? 'No matches' : 'No tunnels'}</Text>
      )}
    </Box>
  );
}

