import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuthModal } from '../src/uninote/components/AuthModal';

describe('UI smoke guards', () => {
  afterEach(() => cleanup());

  it('AuthModal submits email/password sign-in and displays friendly errors', async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Incorrect email or password.' });
    const onClose = vi.fn();
    render(<AuthModal isOpen onClose={onClose} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'student@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Your password'), { target: { value: 'correct-horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Incorrect email or password'));
    expect(onSubmit).toHaveBeenCalledWith('signin', 'student@example.com', 'correct-horse');
    expect(onClose).not.toHaveBeenCalled();

    onSubmit.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AuthModal switches to account creation', () => {
    render(<AuthModal isOpen onClose={() => undefined} onSubmit={async () => ({ ok: true })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.getByPlaceholderText('At least 6 characters')).toBeTruthy();
  });

  it('editor toolbar and hero still ship the required SDK/VS controls (regression guard)', () => {
    const app = readFileSync(resolve(__dirname, '../src/uninote/App.tsx'), 'utf8');
    expect(app).toContain('title="Insert Visual (Code Simulation or Diagram)"');
    expect(app).toContain('data-testid="switch-local-vault"');
    expect(app).toContain('Switch local Vault');
    expect(app).not.toContain('data-testid="switch-to-local"');
    expect(app).not.toContain('Switch to Local');
    expect(app).toContain('aria-label="Zoom in diagram"');
    expect(app).toContain('aria-label="Zoom out diagram"');
    expect(app).toContain('<Code size={20} strokeWidth={2.75} />');
    expect(app).toContain('title="Insert Image (Upload or Web Link)"');
    expect(app).toContain('title="Insert YouTube Video"');
    expect(app).toContain('<AuthModal isOpen={isAuthModalOpen}');
    expect(app.match(/window\.addEventListener\('online'/g) || []).toHaveLength(1);
    expect(app).not.toContain('Sign in with Google');
    expect(app).not.toContain('from \'./firebase\'');
  });

  it('keeps one folder creation pair and removes the requested redundant copy', () => {
    const app = readFileSync(resolve(__dirname, '../src/uninote/App.tsx'), 'utf8');
    const modals = readFileSync(resolve(__dirname, '../src/uninote/components/modals.tsx'), 'utf8');
    expect(app).toContain('Learn, think and note');
    expect(app).not.toContain('A distraction-free thinking environment');
    expect(app).not.toContain('Create First Note');
    expect(app).not.toContain('Create your first folder');
    expect(app.match(/data-testid="folder-new-note"/g)).toHaveLength(1);
    expect(app.match(/data-testid="folder-new-subfolder"/g)).toHaveLength(1);
    expect(app).not.toContain('All fonts are built into the app');
    expect(app).not.toContain('Serif choices get slightly');
    expect(app).toContain('{settingsOpen && (');
    expect(modals).not.toContain('Upload simulation folder / ZIP');
    expect(modals).not.toContain('Multi-file folders are bundled into one interactive visual');
    expect(modals).not.toContain('Choose folder');
  });
});
