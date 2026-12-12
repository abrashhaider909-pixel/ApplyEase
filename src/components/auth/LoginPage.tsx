import React, { useState } from 'react';
import { useApplyEaseStore } from '../../lib/store';
import {
  Eye,
  EyeOff,
  AlertCircle,
  Loader2
} from 'lucide-react';

export const LoginPage: React.FC = () => {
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

      {/* Centered Translucent Login Card (matching reference layout) */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-3.5 sm:p-6">
        <div className="w-full max-w-[380px] rounded-2xl bg-slate-800/75 backdrop-blur-md border border-white/20 shadow-2xl px-5 py-6 sm:px-8 sm:py-9 text-white">
          {/* Centered Logo & Brand */}
          <div className="flex flex-col items-center text-center mb-5 sm:mb-7">
            <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-white p-1 shadow-lg mb-2.5 sm:mb-3 flex items-center justify-center">
              <img
                src="/assets/aistudio/image_1d90d69f.png"
                alt="ApplyEase Brand Identity"
                className="w-full h-full object-contain rounded-full"
              />
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white drop-shadow-sm">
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

          <form onSubmit={handleSubmit} className="space-y-3.5 sm:space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-medium text-white/95 block">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@university.edu"
                className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-white text-slate-900 placeholder:text-slate-400 rounded-md border border-white/30 focus:outline-none focus:ring-2 focus:ring-red-500 shadow-inner"
              />
            </div>

            <div className="space-y-1">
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
                  className="w-full pl-3.5 pr-11 py-2.5 text-base sm:text-sm bg-white text-slate-900 placeholder:text-slate-400 rounded-md border border-white/30 focus:outline-none focus:ring-2 focus:ring-red-500 font-mono shadow-inner"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full mt-2 min-h-[44px] py-2.5 px-4 text-sm font-semibold text-white bg-[#b91c1c] hover:bg-[#991b1b] disabled:bg-red-800/60 rounded-md transition-colors shadow-md flex items-center justify-center gap-2"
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

          <p className="mt-5 sm:mt-6 text-center text-[11px] text-white/80">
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
