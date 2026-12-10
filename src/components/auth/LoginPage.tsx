import React, { useState } from 'react';
import { useApplyEaseStore } from '../../lib/store';
import {
  ShieldCheck,
  Eye,
  EyeOff,
  AlertCircle,
  Loader2
} from 'lucide-react';

interface LoginPageProps {
  onPublicVerifyClick?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onPublicVerifyClick }) => {
  const { authenticate } = useApplyEaseStore();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      const result = await authenticate(email, password);
      if (!result.ok) {
        setError(result.error || 'Sign-in failed. Please try again.');
        setIsLoading(false);
      }
      // On success the store flips `isAuthenticated` and App renders the workspace.
    } catch (err: any) {
      setError(`Unexpected error during sign-in: ${err?.message || 'unknown'}`);
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen relative flex flex-col justify-between selection:bg-red-500/20 selection:text-red-950 font-sans overflow-hidden">
      {/* Full-bleed MCS Campus Background Image */}
      <div className="fixed inset-0 -z-10">
        <img
          src="/assets/aistudio/image_fc9e6a00.png"
          alt="MCS Campus"
          className="w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-slate-900/35 via-slate-900/25 to-red-950/45" />
      </div>

      {/* Top Subtle Verification Action */}
      <header className="relative z-10 py-3 px-4 sm:px-8">
        <div className="max-w-7xl mx-auto flex items-center justify-between text-xs">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/90 text-red-900 shadow-sm border border-red-100">
            <img
              src="/assets/aistudio/image_1d90d69f.png"
              alt="MCS Logo"
              className="w-5 h-5 rounded-full object-contain shrink-0"
            />
            <span className="font-bold tracking-wide">MCS</span>
            <span className="text-red-300">|</span>
            <span className="text-slate-700 font-medium hidden sm:inline">
              Central Academic &amp; Administrative Clearance Portal
            </span>
          </div>

          {onPublicVerifyClick && (
            <button
              onClick={onPublicVerifyClick}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/90 hover:bg-white text-xs text-red-800 font-semibold shadow-sm border border-red-100 transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-red-600" />
              <span>Verify Issued Document</span>
            </button>
          )}
        </div>
      </header>

      {/* Centered Translucent Login Card (matching reference layout) */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-[390px] rounded-2xl bg-slate-800/72 backdrop-blur-md border border-white/20 shadow-2xl px-8 py-9 text-white">
          {/* Centered Logo & Brand */}
          <div className="flex flex-col items-center text-center mb-7">
            <div className="w-16 h-16 rounded-full bg-white p-1 shadow-lg mb-3 flex items-center justify-center">
              <img
                src="/assets/aistudio/image_1d90d69f.png"
                alt="ApplyEase Brand Identity"
                className="w-full h-full object-contain rounded-full"
              />
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-white drop-shadow-sm">
              Apply<span className="text-red-400">Ease</span>
            </h1>
            <p className="text-[11px] text-white/75 mt-1 tracking-wide">
              University Administrative Clearance Portal
            </p>
          </div>

          {error && (
            <div className="mb-4 bg-red-950/85 border border-red-400/50 text-red-100 text-xs p-3 rounded-lg flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-white/95 block">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@university.edu"
                className="w-full px-3.5 py-2.5 text-sm bg-white text-slate-900 placeholder:text-slate-400 rounded-md border border-white/30 focus:outline-none focus:ring-2 focus:ring-red-500 shadow-inner"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-white/95 block">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full pl-3.5 pr-10 py-2.5 text-sm bg-white text-slate-900 placeholder:text-slate-400 rounded-md border border-white/30 focus:outline-none focus:ring-2 focus:ring-red-500 font-mono shadow-inner"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full mt-2 py-2.5 px-4 text-sm font-semibold text-white bg-[#b91c1c] hover:bg-[#991b1b] disabled:bg-red-800/60 rounded-md transition-colors shadow-md flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verifying Credentials…</span>
                </>
              ) : (
                <span>Login</span>
              )}
            </button>
          </form>

          <p className="mt-6 text-center text-[11px] text-white/80">
            ApplyEase · MCS Records Office
          </p>
        </div>
      </main>

      {/* Subtle Footer Spacer */}
      <footer className="relative z-10 py-3 text-center text-[11px] text-white/80 drop-shadow">
        MCS · records@mcs.edu
      </footer>
    </div>
  );
};
