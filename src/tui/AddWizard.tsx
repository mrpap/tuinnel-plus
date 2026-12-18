import React, { useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { StatusMessage, TextInput } from '@inkjs/ui';
import { Modal } from './Modal.js';
import { suggestSubdomain } from '../config/port-map.js';
import { MAX_LABEL_LENGTH, validatePort, validateSubdomain } from '../utils/validation.js';

export interface AddWizardProps {
  defaultZone: string;
  zones: Array<{ id: string; name: string }>;
  /** `label` is trimmed; empty means none. */
  onSubmit: (config: { port: number; subdomain: string; zone: string; label: string }) => void;
  onCancel: () => void;
}

type Step = 'port' | 'subdomain' | 'zone' | 'label';

export function AddWizard({ defaultZone, zones, onSubmit, onCancel }: AddWizardProps) {
  const [step, setStep] = useState<Step>('port');
  const [port, setPort] = useState('');
  const [portError, setPortError] = useState<string | null>(null);
  const [subdomain, setSubdomain] = useState('');
  const [zone, setZone] = useState(defaultZone);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [zoneIndex, setZoneIndex] = useState(() => {
    const i = zones.findIndex(z => z.name === defaultZone);
    return i >= 0 ? i : 0;
  });
  // Refs, not state: a key typed just before Esc must count even before React re-renders
  const touched = useRef(false);
  const confirming = useRef(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const dirty = () => touched.current || step !== 'port';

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

    // Zone step: own navigation + submit so Enter confirms whether or not the
    // selection changed. @inkjs/ui's Select only fires onChange on a *change*,
    // which silently drops "accept the default zone".
    if (step === 'zone' && zones.length > 1) {
      if (key.upArrow) {
        setZoneIndex(i => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setZoneIndex(i => Math.min(zones.length - 1, i + 1));
        return;
      }
      if (key.return) {
        setZone(zones[zoneIndex]?.name ?? defaultZone);
        setStep('label');
        return;
      }
    }
  });

  function handlePortSubmit(value: string) {
    const num = validatePort(value, false);
    if (num === null) {
      setPortError('Port must be 1-65535');
      return;
    }
    setPortError(null);
    setPort(value);
    // Suggest subdomain based on port
    const suggestion = suggestSubdomain(num, process.cwd());
    setSubdomain(suggestion);
    setStep('subdomain');
  }

  function handleSubdomainSubmit(value: string) {
    if (!value.trim()) return;
    const normalized = validateSubdomain(value, false);
    if (normalized === null) return;
    setSubdomain(normalized);
    // Skip zone selection if only one zone
    if (zones.length <= 1) {
      setZone(zones.length === 1 ? zones[0].name : defaultZone);
      setStep('label');
    } else {
      setStep('zone');
    }
  }

  function handleLabelSubmit(value: string) {
    const label = value.trim();
    if (label.length > MAX_LABEL_LENGTH) {
      setLabelError(`At most ${MAX_LABEL_LENGTH} characters`);
      return;
    }
    onSubmit({ port: parseInt(port, 10), subdomain, zone, label });
  }

  const hasZoneStep = zones.length > 1;
  const stepNumber = step === 'port' ? 1 : step === 'subdomain' ? 2 : step === 'zone' ? 3 : hasZoneStep ? 4 : 3;
  const totalSteps = hasZoneStep ? 4 : 3;

  return (
    <Modal title="Add Tunnel" visible>
      {confirmingDiscard && (
        <Box marginBottom={1}>
          <Text color="yellow">Discard changes? Esc again to discard.</Text>
        </Box>
      )}
      <Box marginBottom={1}>
        <Text dimColor>Step {stepNumber} of {totalSteps}</Text>
      </Box>

      {step === 'port' && (
        <Box flexDirection="column">
          <Text bold>Local port number:</Text>
          <Box marginTop={1}>
            <Text color="cyan">&gt; </Text>
            <TextInput
              defaultValue={port}
              placeholder="e.g. 3000"
              onSubmit={handlePortSubmit}
            />
          </Box>
          {portError && (
            <Box marginTop={1}>
              <StatusMessage variant="error">{portError}</StatusMessage>
            </Box>
          )}
          <Box marginTop={1}>
            <Text dimColor>Enter port, Esc to cancel</Text>
          </Box>
        </Box>
      )}

      {step === 'subdomain' && (
        <Box flexDirection="column">
          <Text bold>Subdomain:</Text>
          <Box marginTop={1}>
            <Text color="cyan">&gt; </Text>
            <TextInput
              defaultValue={subdomain}
              placeholder="my-app"
              onSubmit={handleSubdomainSubmit}
            />
          </Box>
          <Box marginTop={1}>
            <Text dimColor>Enter subdomain, Esc to cancel</Text>
          </Box>
        </Box>
      )}

      {step === 'zone' && (
        <Box flexDirection="column">
          <Text bold>Select zone:</Text>
          <Box marginTop={1} flexDirection="column">
            {zones.map((z, i) => (
              <Text key={z.id} color={i === zoneIndex ? 'cyan' : undefined} bold={i === zoneIndex}>
                {i === zoneIndex ? '› ' : '  '}{z.name}
              </Text>
            ))}
          </Box>
          <Box marginTop={1}>
            <Text dimColor>Up/Down to select, Enter to confirm, Esc to cancel</Text>
          </Box>
        </Box>
      )}

      {step === 'label' && (
        <Box flexDirection="column">
          <Text bold>Display name (optional):</Text>
          <Box marginTop={1}>
            <Text color="cyan">&gt; </Text>
            <TextInput placeholder={subdomain} onSubmit={handleLabelSubmit} />
          </Box>
          {labelError && (
            <Box marginTop={1}>
              <StatusMessage variant="error">{labelError}</StatusMessage>
            </Box>
          )}
          <Box marginTop={1}>
            <Text dimColor>Shown in the list instead of the subdomain. Enter to add, Esc to cancel</Text>
          </Box>
        </Box>
      )}
    </Modal>
  );
}
