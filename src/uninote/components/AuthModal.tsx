import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Cloud, Loader2, Lock, Mail, X } from 'lucide-react';
import { cn } from '../lib/utils';

export interface AuthSubmitResult { ok: boolean; error?: string; needsConfirmation?: boolean }

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (mode: 'signin' | 'signup', email: string, password: string) => Promise<AuthSubmitResult>;
}

/** Email + password authentication against Supabase Auth. */
export const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onSubmit }) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setMode('signin'); setEmail(''); setPassword(''); setBusy(false); setError(null);
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || password.length < 6) {
      setError('Enter your email and a password of at least 6 characters.');
      return;
    }
    setBusy(true);
    try {
      const result = await onSubmit(mode, email.trim(), password);
      if (result.ok) close();
      else setError(result.error || 'Authentication failed. Please try again.');
    } catch (err: any) {
      setError(err?.message || 'Authentication failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[100002] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
          onClick={close}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            onClick={e => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Pk-Note cloud account"
            className="w-full max-w-sm rounded-3xl bg-surface border border-white/10 p-6 shadow-2xl relative"
          >
            <button onClick={close} aria-label="Close" className="absolute top-4 right-4 p-1 rounded-lg text-text/40 hover:text-text hover:bg-white/5">
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-2xl bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0" style={{ color: 'var(--accent)' }}>
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-text">
                  {mode === 'signin' ? 'Sign in to Pk-Note' : 'Create Pk-Note account'}
                </h3>
                <p className="text-xs text-text/50">Sync notes, images &amp; visuals across devices</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 p-1 bg-white/5 rounded-2xl border border-white/10 mb-4" role="tablist">
              {(['signin', 'signup'] as const).map(tab => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab}
                  onClick={() => { setMode(tab); setError(null); }}
                  className={cn('py-2 rounded-xl text-xs font-semibold transition-all',
                    mode === tab ? 'bg-accent text-on-accent shadow-md' : 'text-text/60 hover:text-text')}
                >
                  {tab === 'signin' ? 'Sign in' : 'Create account'}
                </button>
              ))}
            </div>

            <form onSubmit={submit} className="space-y-3">
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text/55">Email</span>
                <div className="mt-1 flex items-center gap-2 bg-white/5 border border-white/10 rounded-xl px-3 focus-within:border-accent">
                  <Mail className="w-4 h-4 text-text/40 shrink-0" />
                  <input
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full py-2.5 bg-transparent text-sm text-text outline-none placeholder:text-text/30"
                  />
                </div>
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text/55">Password</span>
                <div className="mt-1 flex items-center gap-2 bg-white/5 border border-white/10 rounded-xl px-3 focus-within:border-accent">
                  <Lock className="w-4 h-4 text-text/40 shrink-0" />
                  <input
                    type="password"
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                    className="w-full py-2.5 bg-transparent text-sm text-text outline-none placeholder:text-text/30"
                  />
                </div>
              </label>

              {error && (
                <div role="alert" className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-3 rounded-xl bg-accent text-on-accent font-bold text-sm hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {busy ? (mode === 'signin' ? 'Signing in…' : 'Creating account…') : (mode === 'signin' ? 'Sign in' : 'Create account')}
              </button>
              <p className="text-[11px] text-text/40 leading-relaxed text-center">
                Your local notes stay on this device until you sign in; signing in migrates them to your private cloud vault.
              </p>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
