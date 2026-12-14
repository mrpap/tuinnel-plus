import { describe, test, expect } from 'bun:test';
import React from 'react';
import { render } from 'ink-testing-library';
import { EditForm } from '../../src/tui/EditForm.js';
import { press, waitFor } from './wait.js';

const ENTER = '\r';
const DOWN = '\x1B[B';

const ZONES = [
  { id: 'z1', name: 'example.com' },
  { id: 'z2', name: 'example.org' },
];

const TUNNEL = { name: 'myapp', port: 4322, subdomain: 'myapp', zone: 'example.com' };

describe('EditForm', () => {
  test('saves with Enter when the zone is left unchanged', async () => {
    let submitted: { port: number; subdomain: string; zone: string } | null = null;
    const { stdin, lastFrame } = render(
      <EditForm
        tunnel={TUNNEL}
        zones={ZONES}
        onSubmit={(changes) => { submitted = changes; }}
        onCancel={() => {}}
      />
    );

    await press({ stdin, lastFrame }, ENTER); // confirm display name
    await press({ stdin, lastFrame }, ENTER); // confirm port
    await press({ stdin, lastFrame }, ENTER); // confirm subdomain
    await press({ stdin, lastFrame }, ENTER); // confirm zone (unchanged — current zone is first in the list)

    expect(submitted).toEqual({ label: '', port: 4322, subdomain: 'myapp', zone: 'example.com' });
  });

  test('saves the newly selected zone when changed', async () => {
    let submitted: { port: number; subdomain: string; zone: string } | null = null;
    const { stdin, lastFrame } = render(
      <EditForm
        tunnel={TUNNEL}
        zones={ZONES}
        onSubmit={(changes) => { submitted = changes; }}
        onCancel={() => {}}
      />
    );

    await press({ stdin, lastFrame }, ENTER); // confirm display name
    await press({ stdin, lastFrame }, ENTER); // confirm port
    await press({ stdin, lastFrame }, ENTER); // confirm subdomain
    await press({ stdin, lastFrame }, DOWN);  // move to example.org
    await press({ stdin, lastFrame }, ENTER); // confirm zone (changed)

    expect(submitted).toEqual({ label: '', port: 4322, subdomain: 'myapp', zone: 'example.org' });
  });

  test('starts on the display name and saves it trimmed', async () => {
    let submitted: Record<string, unknown> | null = null;
    const { stdin, lastFrame } = render(
      <EditForm tunnel={TUNNEL} zones={ZONES} onSubmit={(changes) => { submitted = changes; }} onCancel={() => {}} />
    );

    await press({ stdin, lastFrame }, ' Revolter App ');
    for (let i = 0; i < 4; i++) await press({ stdin, lastFrame }, ENTER);

    expect(submitted).toEqual({ label: 'Revolter App', port: 4322, subdomain: 'myapp', zone: 'example.com' });
  });

  test('keeps the current display name', async () => {
    let submitted: Record<string, unknown> | null = null;
    const { stdin, lastFrame } = render(
      <EditForm tunnel={{ ...TUNNEL, label: 'My App' }} zones={ZONES} onSubmit={(changes) => { submitted = changes; }} onCancel={() => {}} />
    );

    expect(lastFrame()).toContain('My App');
    for (let i = 0; i < 4; i++) await press({ stdin, lastFrame }, ENTER);

    expect(submitted).toEqual({ label: 'My App', port: 4322, subdomain: 'myapp', zone: 'example.com' });
  });

  test('refuses a display name over 60 characters', async () => {
    let submitted: Record<string, unknown> | null = null;
    const { stdin, lastFrame } = render(
      <EditForm tunnel={TUNNEL} zones={ZONES} onSubmit={(changes) => { submitted = changes; }} onCancel={() => {}} />
    );

    await press({ stdin, lastFrame }, 'x'.repeat(61));
    for (let i = 0; i < 4; i++) await press({ stdin, lastFrame }, ENTER);

    expect(submitted).toBeNull();
    expect(lastFrame()).toContain('The display name can be at most 60');
  });
});

describe('EditForm Esc', () => {
  const ESC = '\x1B';
  const PROMPT = 'Discard changes? Esc again to discard.';

  function form() {
    let cancels = 0;
    const app = render(
      <EditForm tunnel={TUNNEL} zones={ZONES} onSubmit={() => {}} onCancel={() => { cancels++; }} />
    );
    return { app, cancels: () => cancels };
  }

  test('Esc without changes closes at once', async () => {
    const { app, cancels } = form();
    await press(app, ESC);
    await waitFor(() => expect(cancels()).toBe(1));
  });

  test('Esc pressed straight after typing still asks (no redraw in between)', async () => {
    const { app, cancels } = form();
    await press(app, '');
    app.stdin.write('1');
    app.stdin.write(ESC);
    await waitFor(() => expect(app.lastFrame()).toContain(PROMPT));
    expect(cancels()).toBe(0);
  });

  test('Esc after editing the port asks first', async () => {
    const { app, cancels } = form();
    await press(app, '\t'); // to the port
    await press(app, '1');
    await press(app, ESC);
    expect(app.lastFrame()).toContain(PROMPT);
    expect(cancels()).toBe(0);
    await press(app, ESC);
    await waitFor(() => expect(cancels()).toBe(1));
  });
});
