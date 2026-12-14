import React, { useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { StatusMessage, TextInput } from '@inkjs/ui';
import { Modal } from './Modal.js';
import { MAX_LABEL_LENGTH } from '../utils/validation.js';

export interface EditFormProps {
  tunnel: { name: string; port: number; subdomain: string; zone: string; label?: string };
  zones: Array<{ id: string; name: string }>;
  /** `label` is trimmed; empty clears it. */
  onSubmit: (changes: { label: string; port: number; subdomain: string; zone: string }) => void;
  onCancel: () => void;
}

type Field = 'label' | 'port' | 'subdomain' | 'zone';
const FIELDS: Field[] = ['label', 'port', 'subdomain', 'zone'];

export function EditForm({ tunnel, zones, onSubmit, onCancel }: EditFormProps) {
  const [activeField, setActiveField] = useState<Field>('label');
  const [label, setLabel] = useState(tunnel.label ?? '');
  const [port, setPort] = useState(String(tunnel.port));
  const [subdomain, setSubdomain] = useState(tunnel.subdomain);
  const [zoneIndex, setZoneIndex] = useState(() => {
    const idx = zones.findIndex(z => z.name === tunnel.zone);
    return idx >= 0 ? idx : 0;
  });
  const [error, setError] = useState<string | null>(null);
  // Refs, not state: a key typed just before Esc must count even before React re-renders
  const touched = useRef(false);
  const confirming = useRef(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const dirty = () => touched.current;

  const activeIndex = FIELDS.indexOf(activeField);

  useInput((input, key) => {
    if (key.escape) {
      if (dirty() && !confirming.current) {
        confirming.current = true;
        setConfirmingDiscard(true);
        return;
      }
      onCancel();
      return;
    }
    if (!key.tab && !key.return) touched.current = true;
    if (confirming.current) {
      confirming.current = false;
      setConfirmingDiscard(false);
    }

    if (key.tab) {
      const next = (activeIndex + 1) % FIELDS.length;
      setActiveField(FIELDS[next]);
      setError(null);
      return;
    }

    // Zone field: EditForm owns navigation + submit. @inkjs/ui's Select only
    // fires onChange when the value *changes*, so relying on it silently drops
    // "save the current zone" (Enter on the already-selected zone). Driving the
    // list ourselves keeps zoneIndex current and lets Enter always submit.
    if (activeField === 'zone' && zones.length > 1) {
      if (key.upArrow) {
        setZoneIndex(i => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setZoneIndex(i => Math.min(zones.length - 1, i + 1));
        return;
      }
      if (key.return) {
        submitForm();
        return;
      }
    }
  });

  function submitForm(sub = subdomain, zone = zones[zoneIndex]?.name ?? tunnel.zone) {
    if (label.trim().length > MAX_LABEL_LENGTH) {
      setActiveField('label');
      setError(`The display name can be at most ${MAX_LABEL_LENGTH} characters`);
      return;
    }
    const num = parseInt(port, 10);
    if (isNaN(num) || num < 1 || num > 65535) {
      setActiveField('port');
      setError('Port must be 1-65535');
      return;
    }
    if (!sub.trim()) {
      setActiveField('subdomain');
      setError('Subdomain is required');
      return;
    }
    setError(null);
    onSubmit({ label: label.trim(), port: num, subdomain: sub.trim(), zone });
  }

  function handlePortSubmit(value: string) {
    setPort(value);
    setActiveField('subdomain');
  }

  function handleSubdomainSubmit(value: string) {
    setSubdomain(value);
    if (zones.length <= 1) {
      // Auto-submit since zone can't change
      submitForm(value, zones.length === 1 ? zones[0].name : tunnel.zone);
    } else {
      setActiveField('zone');
    }
  }

  function fieldColor(field: Field): string | undefined {
    return field === activeField ? 'cyan' : 'gray';
  }

  return (
    <Modal title={`Edit: ${tunnel.name}`} visible>
      <Box flexDirection="column">
        {confirmingDiscard && (
          <Box marginBottom={1}>
            <Text color="yellow">Discard changes? Esc again to discard.</Text>
          </Box>
        )}
        {error && (
          <Box marginBottom={1}>
            <StatusMessage variant="error">{error}</StatusMessage>
          </Box>
        )}

        {/* Display name field */}
        <Box marginBottom={1} flexDirection="column">
          <Text color={fieldColor('label')} bold={activeField === 'label'}>
            Display name (optional):
          </Text>
          {activeField === 'label' ? (
            <Box>
              <Text color="cyan">&gt; </Text>
              <TextInput
                defaultValue={label}
                placeholder={tunnel.subdomain}
                onChange={setLabel}
                onSubmit={() => setActiveField('port')}
              />
            </Box>
          ) : (
            <Text>  {label.trim() || <Text dimColor>{tunnel.subdomain}</Text>}</Text>
          )}
        </Box>

        {/* Port field */}
        <Box marginBottom={1} flexDirection="column">
          <Text color={fieldColor('port')} bold={activeField === 'port'}>
            Port:
          </Text>
          {activeField === 'port' ? (
            <Box>
              <Text color="cyan">&gt; </Text>
              <TextInput
                defaultValue={port}
                onSubmit={handlePortSubmit}
              />
            </Box>
          ) : (
            <Text>  {port}</Text>
          )}
        </Box>

        {/* Subdomain field */}
        <Box marginBottom={1} flexDirection="column">
          <Text color={fieldColor('subdomain')} bold={activeField === 'subdomain'}>
            Subdomain:
          </Text>
          {activeField === 'subdomain' ? (
            <Box>
              <Text color="cyan">&gt; </Text>
              <TextInput
                defaultValue={subdomain}
                onSubmit={handleSubdomainSubmit}
              />
            </Box>
          ) : (
            <Text>  {subdomain}</Text>
          )}
        </Box>

        {/* Zone field */}
        <Box marginBottom={1} flexDirection="column">
          <Text color={fieldColor('zone')} bold={activeField === 'zone'}>
            Zone:
          </Text>
          {activeField === 'zone' && zones.length > 1 ? (
            <Box flexDirection="column">
              {zones.map((z, i) => (
                <Text key={z.id} color={i === zoneIndex ? 'cyan' : undefined} bold={i === zoneIndex}>
                  {i === zoneIndex ? '› ' : '  '}{z.name}
                </Text>
              ))}
            </Box>
          ) : (
            <Text>  {zones[zoneIndex]?.name ?? tunnel.zone}</Text>
          )}
        </Box>

        <Box marginTop={1}>
          <Text dimColor>Tab to switch fields, Enter to save, Esc to cancel</Text>
        </Box>
      </Box>
    </Modal>
  );
}
