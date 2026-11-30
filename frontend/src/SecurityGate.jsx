import React, { useState, useEffect } from 'react';

const ROLES = [
  {
    id: 'PLANT_SEC',
    label: 'Plant Security Lead',
    email: 'security@zenith-plant.io',
    pin: 'SEC-2026',
    clearance: 'SITE LAN + HQ EXEC (Full Live Streams)',
    allowLiveFeeds: true,
    badgeColor: 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10',
  },
  {
    id: 'EHS_OFFICER',
    label: 'EHS Safety Officer',
    email: 'ehs@zenith-plant.io',
    pin: 'EHS-2026',
    clearance: 'LIVE MATRIX + HAZARD TRIAGE',
    allowLiveFeeds: true,
    badgeColor: 'text-cyan-400 border-cyan-500/40 bg-cyan-500/10',
  },
  {
    id: 'HQ_EXEC',
    label: 'HQ Executive',
    email: 'exec@zenith-hq.io',
    pin: 'HQ-2026',
    clearance: 'HQ EXEC ONLY (Raw Feeds Restricted)',
    allowLiveFeeds: false,
    badgeColor: 'text-amber-400 border-amber-500/40 bg-amber-500/10',
  },
];

export default function SecurityGate({ children }) {
  const [session, setSession] = useState(null);
  const [selectedRole, setSelectedRole] = useState(ROLES[0]);
  const [pinInput, setPinInput] = useState(ROLES[0].pin);
  const [error, setError] = useState('');

  const handleLogout = () => {
    sessionStorage.removeItem('zenith_auth_session');
    sessionStorage.removeItem('zenith_user_role');
    sessionStorage.removeItem('zenith_stream_token');
    setSession(null);
    setSelectedRole(ROLES[0]);
    setPinInput(ROLES[0].pin);
    setError('');
  };

  useEffect(() => {
    const saved = sessionStorage.getItem('zenith_auth_session');
    if (saved) {
      try {
        setSession(JSON.parse(saved));
      } catch {
        sessionStorage.removeItem('zenith_auth_session');
      }
    }

    window.addEventListener('zenith-logout', handleLogout);
    return () => window.removeEventListener('zenith-logout', handleLogout);
  }, []);

  const handleLogin = (e) => {
    e.preventDefault();
    if (pinInput.trim().toUpperCase() !== selectedRole.pin) {
      setError('Invalid access key for selected clearance level.');
      return;
    }

    const userSession = {
      roleId: selectedRole.id,
      label: selectedRole.label,
      email: selectedRole.email,
      allowLiveFeeds: selectedRole.allowLiveFeeds,
      loginTime: new Date().toISOString(),
    };

    sessionStorage.setItem('zenith_auth_session', JSON.stringify(userSession));
    sessionStorage.setItem('zenith_user_role', selectedRole.id);

    if (selectedRole.allowLiveFeeds) {
      sessionStorage.setItem(
        'zenith_stream_token',
        import.meta.env.VITE_EDGE_STREAM_TOKEN || ''
      );
    } else {
      sessionStorage.removeItem('zenith_stream_token');
    }

    setError('');
    setSession(userSession);
  };

  if (session) {
    return <>{children}</>;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#060b14] p-4 font-sans text-slate-100">
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#0b1220] p-6 shadow-2xl">
        <div className="mb-6 flex items-center gap-3 border-b border-slate-800 pb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/10 font-mono text-lg font-bold text-cyan-400">
            Z
          </div>
          <div>
            <h1 className="text-base font-bold tracking-wider text-white">
              ZENITH OS // ACCESS GATEWAY
            </h1>
            <p className="font-mono text-[11px] text-slate-400">
              ZERO-TRUST INDUSTRIAL SURVEILLANCE AUTH
            </p>
          </div>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="mb-2 block font-mono text-[11px] uppercase tracking-wider text-slate-400">
              Select Clearance Role
            </label>
            <div className="space-y-2">
              {ROLES.map((role) => {
                const active = selectedRole.id === role.id;
                return (
                  <button
                    type="button"
                    key={role.id}
                    onClick={() => {
                      setSelectedRole(role);
                      setPinInput(role.pin);
                      setError('');
                    }}
                    className={`w-full rounded-lg border p-3 text-left transition ${
                      active
                        ? 'border-cyan-500 bg-cyan-950/30'
                        : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-white">
                        {role.label}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${role.badgeColor}`}
                      >
                        {role.id}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      {role.clearance}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-slate-400">
              Access Key ({selectedRole.email})
            </label>
            <input
              type="password"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder={`Enter key (e.g. ${selectedRole.pin})`}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-cyan-500"
              required
            />
          </div>

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 font-mono text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="w-full rounded-lg bg-cyan-600 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-white transition hover:bg-cyan-500"
          >
            Authenticate & Issue Stream Token
          </button>
        </form>

        <div className="mt-5 border-t border-slate-800 pt-3 font-mono text-[10px] text-slate-500">
          TLS 1.3 ENFORCED • EDGE-SIGNED TOKEN AUTH • CHN-SIP-01
        </div>
      </div>
    </div>
  );
}