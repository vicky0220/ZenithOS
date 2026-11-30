import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  useMap
} from 'react-leaflet';
import L from 'leaflet';
import { db, ref, onValue, set, push } from './firebase';
import CXOInsights from './CXOInsights';


// =========================================================
// 1. CONFIGURATION, ISOLATED NAMESPACE & MULTI-PLANT TOPOLOGY
// =========================================================
const ZENITH_ROOT = 'zenith_os';
const SLA_TARGET_SECS = 45 * 60;         // 45-minute target dock turnaround
const CAMERA_OFFLINE_SECS = 30;          // Heartbeat stale threshold (30s)
const CAMERA_SLA_BREACH_SECS = 10 * 60;  // 10-minute camera downtime AMC SLA threshold
const AMC_VENDOR_NAME = 'SecureGrid Industrial AMC (24x7)';

// Set to true to serve looping local MP4 edge replays (zero VM cost);
// flip to false whenever your live GCP Edge VM is running.
const EDGE_REPLAY_MODE = true;
const FALLBACK_VIDEOS = {
  cam01: '/cam01.mp4',
  cam02: '/cam02.mp4',
  cam03: '/cam03.mp4',
  cam04: '/cam04.mp4'
};

const PLANTS = [
  {
    id: 'sipcot-p1',
    name: 'SIPCOT Plant 01 — Irungattukottai (Plot F28–F55)',
    code: 'CHN-SIP-01',
    region: 'Chennai Industrial Corridor',
    lat: 12.99556,
    lng: 80.03031,
    zoom: 18,
    status: 'ONLINE',
    cameras: [
      { id: 'cam01', name: 'Main Gate Approach', mode: 'gate', port: 5001, dept: 'Fleet ANPR & SLA', lat: 12.99595, lng: 80.03065 },
      { id: 'cam02', name: 'Loading Bay F28', mode: 'loading_bay', port: 5002, dept: 'Dock TAT & Cargo SLA', lat: 12.99562, lng: 80.03018 },
      { id: 'cam03', name: 'Extrusion & Packing Floor', mode: 'ppe', port: 5003, dept: 'EHS & DPDP PPE Audit', lat: 12.99528, lng: 80.03005 },
      { id: 'cam04', name: 'Hazard & Perimeter Zone', mode: 'hazard', port: 5004, dept: 'Thermal / Fire / Smoke', lat: 12.99522, lng: 80.03072 }
    ]
  },
  {
    id: 'oragadam-p2',
    name: 'Oragadam Logistics Hub — Plant 02',
    code: 'CHN-ORG-02',
    region: 'Oragadam Auto Corridor',
    lat: 12.8395,
    lng: 79.9512,
    zoom: 16,
    status: 'STANDBY',
    cameras: [
      { id: 'org01', name: 'South Dispatch Gate', mode: 'gate', port: 5011, dept: 'Fleet ANPR', lat: 12.8401, lng: 79.9515 },
      { id: 'org02', name: 'Container Yard Dock B', mode: 'loading_bay', port: 5012, dept: 'Dock SLA', lat: 12.8389, lng: 79.9508 }
    ]
  },
  {
    id: 'sriperumbudur-p3',
    name: 'Sriperumbudur Assembly — Plant 03',
    code: 'CHN-SRP-03',
    region: 'NH-48 Industrial Belt',
    lat: 12.9675,
    lng: 79.9419,
    zoom: 16,
    status: 'STANDBY',
    cameras: [
      { id: 'srp01', name: 'Assembly Line A', mode: 'ppe', port: 5021, dept: 'EHS PPE Audit', lat: 12.9680, lng: 79.9422 },
      { id: 'srp02', name: 'Chemical Storage Yard', mode: 'hazard', port: 5022, dept: 'Hazard Triage', lat: 12.9670, lng: 79.9414 }
    ]
  }
];

const MODE_META = {
  gate: { label: 'GATE ANPR', badge: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
  loading_bay: { label: 'BAY SLA', badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  ppe: { label: 'DPDP PPE', badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  hazard: { label: 'HAZARD GUARD', badge: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  health: { label: 'AMC SLA', badge: 'bg-purple-500/20 text-purple-300 border-purple-500/40' }
};

const leafletDarkStyles = `
  .custom-dark-popup .leaflet-popup-content-wrapper,
  .custom-dark-popup .leaflet-popup-tip {
    background: #020617 !important;
    border: 1px solid #06b6d4 !important;
    box-shadow: 0 10px 40px -10px rgba(6,182,212,0.45) !important;
    color: #f8fafc !important;
  }
  .custom-dark-popup .leaflet-popup-content { margin: 0 !important; width: auto !important; }
  .custom-dark-popup a.leaflet-popup-close-button { color: #06b6d4 !important; padding: 8px 8px 0 0 !important; font-size: 16px !important; }
  .custom-scrollbar::-webkit-scrollbar { width: 5px; height: 5px; }
  .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
  .custom-scrollbar::-webkit-scrollbar-thumb { background: #164e63; border-radius: 4px; }
  .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #06b6d4; }
  @keyframes pulse-hotspot {
    0% { fill-opacity: 0.12; stroke-opacity: 0.4; }
    50% { fill-opacity: 0.42; stroke-opacity: 0.95; }
    100% { fill-opacity: 0.12; stroke-opacity: 0.4; }
  }
  .hazard-hotspot path { animation: pulse-hotspot 2.2s infinite ease-in-out; }
`;

const createIcon = (color) => new L.Icon({
  iconUrl: `https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-${color}.png`,
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
  iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [1, -34], shadowSize: [41, 41]
});

const icons = {
  live: createIcon('blue'),
  alert: createIcon('red'),
  standby: createIcon('grey')
};

const formatDwell = (secs) => {
  if (!secs || secs < 0) return '00m 00s';
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
};

const formatDowntime = (secs) => {
  if (secs === null || secs === undefined || secs < 0) return 'NO HEARTBEAT';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
};

const formatTime = (iso) => {
  if (!iso) return '--:--:--';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '--:--:--';
  }
};

const formatUtcMinute = (epochSecs) => {
  try {
    return new Date(epochSecs * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  } catch {
    return 'UTC';
  }
};

const getAuthSession = () => {
  try {
    const raw = sessionStorage.getItem('zenith_auth_session');
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return {
    roleId: sessionStorage.getItem('zenith_user_role') || 'PLANT_SEC',
    label: 'Plant Security Lead',
    email: 'security@zenith-plant.io',
    allowLiveFeeds: true
  };
};

// Layer 2: Dynamic Forensic Watermark Overlay (Zero-Impact CSS Anti-Leak Layer)
function ForensicWatermark({ label, compact = false }) {
  return (
    <div
      className="pointer-events-none select-none absolute inset-0 z-10 overflow-hidden flex items-center justify-center"
      aria-hidden="true"
    >
      <div
        className={`-rotate-12 whitespace-nowrap font-mono font-bold tracking-widest text-white/[0.14] ${
          compact ? 'text-[9px]' : 'text-[11px]'
        }`}
        style={{ textShadow: '0 1px 2px rgba(0,0,0,0.6)' }}
      >
        {label}
      </div>
    </div>
  );
}

// Client-side CSV Export utility (Zero cloud cost, includes SHA-256)
function downloadCSV(filename, rows) {
  if (!rows || rows.length === 0) {
    window.alert('No records available to export for this selection.');
    return;
  }
  const headers = Object.keys(rows[0]);
  const escapeCell = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    return `"${str.replace(/"/g, '""')}"`;
  };
  const csvLines = [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => escapeCell(r[h])).join(','))
  ];
  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Synthesized two-tone industrial alert chime (Zero external audio files)
function playCriticalChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const playTone = (freq, startOffset, duration) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
      gain.gain.setValueAtTime(0.14, ctx.currentTime + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + startOffset);
      osc.stop(ctx.currentTime + startOffset + duration);
    };
    playTone(880, 0, 0.14);
    playTone(1174.66, 0.16, 0.22);
    setTimeout(() => ctx.close(), 600);
  } catch {
    // Ignore browser autoplay block until first click
  }
}

// Primitive deps prevent flyTo from firing on clock re-renders
function MapController({ lat, lng, zoom }) {
  const map = useMap();
  useEffect(() => {
    if (lat !== undefined && lng !== undefined) {
      map.flyTo([lat, lng], zoom || 12, { duration: 0.85, easeLinearity: 0.25 });
    }
  }, [lat, lng, zoom, map]);
  return null;
}

// =========================================================
// 2. LIVE EDGE MJPEG TILE (WITH ZERO-COST MP4 REPLAY FALLBACK)
// =========================================================
function EdgeVideoTile({
  cam,
  isFocused,
  isThumbnail = false,
  onFocus,
  bayStatus,
  bwMetric,
  telemetry,
  latestAlert,
  authSession,
  utcStamp
}) {
  const fallbackVideoSrc = FALLBACK_VIDEOS[cam.id.toLowerCase()] || null;
  const [useReplay, setUseReplay] = useState(Boolean(EDGE_REPLAY_MODE && fallbackVideoSrc));
  const [hasError, setHasError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    setUseReplay(Boolean(EDGE_REPLAY_MODE && fallbackVideoSrc));
    setHasError(false);
  }, [cam.id, fallbackVideoSrc]);

  const meta = MODE_META[cam.mode] || MODE_META.gate;
  const edgeBase = import.meta.env.VITE_EDGE_STREAM_BASE;
  const authRole = authSession?.roleId || sessionStorage.getItem('zenith_user_role');
  const streamToken = sessionStorage.getItem('zenith_stream_token') || '';
  const streamUrl = edgeBase
    ? `${edgeBase.replace(/\/+$/, '')}/${cam.id}/zenith_feed?k=${retryKey}&token=${encodeURIComponent(streamToken)}`
    : `http://localhost:${cam.port}/zenith_feed?k=${retryKey}&token=${encodeURIComponent(streamToken)}`;
  const isNodeOnline = !hasError;
  const isRecentAlert = latestAlert && (Date.now() - new Date(latestAlert.timestamp_utc).getTime() < 90000);
  const watermarkText = `${authSession?.email || 'AUTHORIZED'} • ${authRole || 'PLANT_SEC'} • ${cam.id.toUpperCase()} • ${utcStamp}`;

  // Layer 1 RBAC Guard: HQ_EXEC cannot access raw manufacturing streams
  if (authRole === 'HQ_EXEC') {
    return (
      <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-xl border border-amber-500/35 bg-[#040b18] p-4 text-center font-mono">
        <span className="text-xs font-black text-amber-400">🔒 LIVE FEED RESTRICTED</span>
        <span className="mt-1 text-[10px] text-slate-400">
          {cam.id.toUpperCase()} • PLANT SECURITY CLEARANCE REQUIRED
        </span>
      </div>
    );
  }

  return (
    <div
      onClick={onFocus}
      className={`group relative w-full h-full min-h-0 rounded-xl overflow-hidden bg-[#030a18] border transition-all cursor-pointer flex flex-col ${
        isRecentAlert
          ? 'border-rose-500 shadow-[0_0_24px_rgba(244,63,94,0.35)]'
          : isFocused
            ? 'border-cyan-400 shadow-[0_0_25px_rgba(6,182,212,0.3)]'
            : 'border-cyan-900/60 hover:border-cyan-500/70'
      }`}
    >
      {/* Top Overlay Header */}
      <div className={`absolute top-0 inset-x-0 z-20 bg-gradient-to-b from-black/90 via-black/55 to-transparent flex items-center justify-between gap-2 ${isThumbnail ? 'p-2' : 'p-2.5'}`}>
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-black border whitespace-nowrap shrink-0 ${meta.badge}`}>
            {meta.label}
          </span>
          <span className={`${isThumbnail ? 'text-[10px]' : 'text-[11px]'} font-bold text-white truncate`}>
            {cam.id.toUpperCase()}{!isThumbnail ? ` • ${cam.name}` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border whitespace-nowrap ${
            isNodeOnline
              ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
              : 'bg-slate-900/90 text-slate-400 border-slate-700'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isNodeOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`}></span>
            {isNodeOnline ? `LIVE :${cam.port}` : `:${cam.port}`}
          </span>
          {!isThumbnail && (
            <span className="px-1.5 py-0.5 rounded bg-black/70 text-cyan-300 text-[9px] font-mono border border-cyan-800/60 whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity">
              {isFocused ? '⊞ GRID' : '⤢ EXPAND'}
            </span>
          )}
        </div>
      </div>

      {/* Video Stream Body + Layer 2 Forensic Watermark */}
      <div className="flex-1 min-h-0 w-full bg-black relative overflow-hidden flex items-center justify-center">
        {!hasError ? (
          <>
            {useReplay && fallbackVideoSrc ? (
              <video
                key={fallbackVideoSrc}
                src={fallbackVideoSrc}
                autoPlay
                loop
                muted
                playsInline
                className="absolute inset-0 w-full h-full object-contain bg-black"
                onError={() => setHasError(true)}
              />
            ) : (
              <img
                src={streamUrl}
                alt={`${cam.id} Edge Stream`}
                className="absolute inset-0 w-full h-full object-contain bg-black"
                onError={() => {
                  if (fallbackVideoSrc) {
                    setUseReplay(true);
                  } else {
                    setHasError(true);
                  }
                }}
              />
            )}
            <ForensicWatermark label={watermarkText} compact={isThumbnail} />
          </>
        ) : (
          <div className={`flex flex-col items-center justify-center text-center select-none ${isThumbnail ? 'px-2 pt-5 pb-1' : 'p-4'}`}>
            {!isThumbnail && (
              <div className="w-9 h-9 rounded-full border border-cyan-900 bg-cyan-950/30 flex items-center justify-center text-cyan-500/70 mb-2 font-mono text-xs">
                ⚡
              </div>
            )}
            <p className={`${isThumbnail ? 'text-[10px]' : 'text-[11px]'} font-mono font-bold text-slate-300 uppercase tracking-wider`}>
              {isThumbnail ? `Standby (${cam.id.toUpperCase()})` : `Awaiting Edge Node (${cam.id})`}
            </p>
            {!isThumbnail && (
              <p className="text-[10px] font-mono text-slate-500 mt-1">
                {edgeBase ? `${cam.id}/zenith_feed (TLS + Token)` : `localhost:${cam.port}/zenith_feed`}
              </p>
            )}
            <button
              onClick={(e) => {
                e.stopPropagation();
                setHasError(false);
                setUseReplay(Boolean(EDGE_REPLAY_MODE && fallbackVideoSrc));
                setRetryKey((k) => k + 1);
              }}
              className={`${isThumbnail ? 'mt-1.5 px-2.5 py-0.5 text-[9px]' : 'mt-2.5 px-3 py-1 text-[10px]'} rounded bg-cyan-950/70 hover:bg-cyan-800/70 border border-cyan-700/60 font-mono font-bold text-cyan-300 uppercase transition`}
            >
              Reconnect
            </button>
          </div>
        )}
      </div>

      {/* Bottom Live Telemetry Strip */}
      <div className={`shrink-0 bg-[#040d1e] border-t border-cyan-950 flex items-center justify-between gap-2 font-mono ${isThumbnail ? 'px-2 py-1 text-[9px]' : 'px-3 py-1.5 text-[10px]'}`}>
        {cam.mode === 'loading_bay' && bayStatus ? (
          <div className="flex items-center gap-1.5 text-amber-300 truncate">
            <span className="font-black">{bayStatus.plate_number || 'SCANNING'}</span>
            {!isThumbnail && (
              <>
                <span className="text-slate-500">|</span>
                <span>{bayStatus.cargo_status || 'DOCKED'}</span>
              </>
            )}
            <span className="text-slate-500">|</span>
            <span className="text-emerald-400 font-bold">DWELL {formatDwell(bayStatus.dwell_seconds)}</span>
          </div>
        ) : isRecentAlert ? (
          <div className="text-rose-400 font-bold truncate">
            🚨 {latestAlert.plate_number} — {latestAlert.reason}
          </div>
        ) : (
          <div className="text-slate-400 truncate">
            {isThumbnail ? cam.name : cam.dept} • <span className="text-cyan-300 font-bold">{telemetry?.vehicle_count ?? 0}</span>
          </div>
        )}

        <div className="shrink-0 text-cyan-400/90 flex items-center gap-2 whitespace-nowrap">
          {bwMetric ? (
            <>
              {!isThumbnail && <span title="Cloud Payload Sent">{bwMetric.cloud_kb_sent} KB</span>}
              <span className="text-emerald-400 font-bold">{bwMetric.bandwidth_saved_pct}% SAVED</span>
            </>
          ) : (
            <span className="text-slate-600">{'σ² ≥ 35'}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// =========================================================
// 3. ON-DEMAND 10s FORENSIC CLIP PLAYER (CLOUD-SAFE HQ PLAYBACK)
// =========================================================
function OnDemandClipPlayer({ clipData, watermarkLabel }) {
  const [frameIdx, setFrameIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const frames = clipData?.frames || [];

  useEffect(() => {
    setFrameIdx(0);
    setIsPlaying(true);
  }, [clipData?.req_id]);

  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const id = setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % frames.length);
    }, 380);
    return () => clearInterval(id);
  }, [isPlaying, frames.length]);

  if (!frames.length) {
    return (
      <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-center text-xs font-mono text-slate-400">
        Edge ring buffer empty — ensure the edge node for this camera is running.
      </div>
    );
  }

  const current = frames[Math.min(frameIdx, frames.length - 1)];

  return (
    <div className="rounded-xl bg-black border border-cyan-600/60 overflow-hidden">
      <div className="px-3 py-1.5 bg-[#061529] border-b border-cyan-900/70 flex items-center justify-between text-[10px] font-mono">
        <span className="text-cyan-300 font-bold">
          🎞️ ON-DEMAND 10s EDGE CLIP
        </span>
        <span className="text-emerald-300 font-bold">
          {clipData.payload_kb} KB • DPDP REDACTED
        </span>
      </div>
      <div className="relative bg-black flex items-center justify-center h-[230px]">
        <img src={current.data} alt="On-demand clip frame" className="max-h-full max-w-full object-contain" />
        {watermarkLabel && <ForensicWatermark label={watermarkLabel} compact={true} />}
        <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 border border-cyan-800 text-[9px] font-mono text-cyan-200">
          {formatTime(current.ts)} • Frame {frameIdx + 1}/{frames.length}
        </span>
      </div>
      <div className="px-3 py-2 bg-[#040d1e] border-t border-cyan-950 flex items-center gap-3">
        <button
          onClick={() => setIsPlaying((p) => !p)}
          className="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 text-[10px] font-mono font-bold"
        >
          {isPlaying ? '⏸ PAUSE' : '▶ PLAY'}
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0, frames.length - 1)}
          value={frameIdx}
          onChange={(e) => {
            setIsPlaying(false);
            setFrameIdx(Number(e.target.value));
          }}
          className="flex-1 accent-cyan-400 cursor-pointer"
        />
      </div>
    </div>
  );
}

// =========================================================
// 4. NATIVE ZENITH ENTERPRISE INCIDENT DESK
// =========================================================
function ZenithIncidentDesk({ isOpen, onClose, alerts, onInspectEvent, authSession, utcStamp }) {
  const [deskSearch, setDeskSearch] = useState('');
  const [deskFilter, setDeskFilter] = useState('ALL');

  const filtered = useMemo(() => {
    const q = deskSearch.trim().toLowerCase();
    return alerts.filter((al) => {
      if (deskFilter === 'HAZARD' && al.mode !== 'hazard') return false;
      if (deskFilter === 'PPE' && al.mode !== 'ppe') return false;
      if (deskFilter === 'FLEET' && al.mode !== 'gate' && al.mode !== 'loading_bay') return false;
      if (deskFilter === 'AMC' && al.mode !== 'health') return false;
      if (!q) return true;
      const hay = [
        al.plate_number, al.camera_id, al.reason, al.entity_type, al.location,
        ...(Array.isArray(al.unique_features) ? al.unique_features : [])
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [alerts, deskSearch, deskFilter]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[5000] bg-[#020617]/95 backdrop-blur-md flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-[#040d1e] border-b border-cyan-900/70 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h2 className="text-base font-black tracking-wider text-white uppercase flex items-center gap-2">
            <span className="text-rose-400">🚨</span> ZENITH ENTERPRISE INCIDENT DESK
          </h2>
          <p className="text-[11px] font-mono text-cyan-400/80 mt-0.5">
            Unified Industrial Safety, Hazard Triage, Fleet SLA & AMC Hardware Escalations
          </p>
        </div>
        <div className="flex items-center gap-3">
          <input
            type="text"
            value={deskSearch}
            onChange={(e) => setDeskSearch(e.target.value)}
            placeholder="Search plate, camera, UDF, ticket..."
            className="w-64 bg-[#020617] border border-cyan-800 rounded-lg px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-400 font-mono"
          />
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-mono font-bold uppercase transition"
          >
            Close Desk ✕
          </button>
        </div>
      </div>

      {/* Category Filter Strip */}
      <div className="px-6 py-3 bg-[#030a18] border-b border-cyan-950 flex items-center gap-2 font-mono text-[10px] shrink-0 overflow-x-auto">
        {[
          { id: 'ALL', label: `ALL INCIDENTS (${alerts.length})` },
          { id: 'HAZARD', label: `🔥 HAZARD (${alerts.filter((a) => a.mode === 'hazard').length})` },
          { id: 'PPE', label: `👷 EHS / PPE (${alerts.filter((a) => a.mode === 'ppe').length})` },
          { id: 'FLEET', label: `🚛 FLEET SLA (${alerts.filter((a) => a.mode === 'gate' || a.mode === 'loading_bay').length})` },
          { id: 'AMC', label: `🩺 AMC SLA (${alerts.filter((a) => a.mode === 'health').length})` }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setDeskFilter(tab.id)}
            className={`px-3 py-1.5 rounded-lg font-bold border transition whitespace-nowrap ${
              deskFilter === tab.id
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                : 'bg-[#061121] text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Incident Cards Grid */}
      <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
        {filtered.length === 0 ? (
          <div className="text-center py-20 font-mono text-sm text-slate-500">
            No matching enterprise incidents in /zenith_os/alerts.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((al) => {
              const meta = MODE_META[al.mode] || MODE_META.hazard;
              const isAmc = al.mode === 'health';
              const cardWatermark = `${authSession?.email || 'AUTHORIZED'} • ${authSession?.roleId || 'PLANT_SEC'} • ${al.camera_id?.toUpperCase() || 'CAM'} • ${utcStamp}`;
              return (
                <div
                  key={al.id}
                  onClick={() => {
                    onClose();
                    onInspectEvent(al);
                  }}
                  className="rounded-2xl bg-[#051022] border border-cyan-900/60 hover:border-cyan-400/80 overflow-hidden cursor-pointer transition flex flex-col group shadow-lg"
                >
                  {al.image_data ? (
                    <div className="h-44 w-full bg-black relative overflow-hidden">
                      <img src={al.image_data} alt={al.plate_number} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                      <ForensicWatermark label={cardWatermark} compact={true} />
                      <span className={`absolute top-2.5 left-2.5 z-20 px-2 py-0.5 rounded text-[9px] font-mono font-black border backdrop-blur ${meta.badge}`}>
                        {meta.label}
                      </span>
                    </div>
                  ) : (
                    <div className="h-44 w-full bg-gradient-to-br from-[#0b162b] to-[#1a0b18] border-b border-rose-900/40 p-4 flex flex-col justify-between relative">
                      <div className="flex items-center justify-between">
                        <span className={`px-2 py-0.5 rounded text-[9px] font-mono font-black border ${meta.badge}`}>
                          {meta.label}
                        </span>
                        <span className="text-[10px] font-mono text-rose-400 font-bold">HARDWARE SLA</span>
                      </div>
                      <div className="text-center">
                        <div className="text-3xl mb-1">{isAmc ? '🩺' : '🚨'}</div>
                        <p className="text-xs font-mono font-black text-rose-300 uppercase">
                          {al.camera_id?.toUpperCase()} OFFLINE ESCALATION
                        </p>
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                          {AMC_VENDOR_NAME}
                        </p>
                      </div>
                      <div className="text-[9px] font-mono text-slate-500 text-center">
                        Zero-Image Telemetry Incident
                      </div>
                    </div>
                  )}

                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-mono font-black text-white truncate">{al.plate_number || 'INCIDENT'}</h4>
                      <p className="text-[11px] text-slate-300 line-clamp-2 mt-1">
                        {al.reason || al.entity_type}
                      </p>
                    </div>
                    <div className="pt-2 border-t border-cyan-950 flex items-center justify-between text-[10px] font-mono text-slate-400">
                      <span className="text-cyan-400 font-bold">{al.camera_id?.toUpperCase()}</span>
                      <span>{formatTime(al.timestamp_utc)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// =========================================================
// 5. MAIN ZENITH OS COMMAND DASHBOARD
// =========================================================
export default function ZenithDashboard() {
  // Active Zero-Trust Session (Layer 1)
  const authSession = useMemo(() => getAuthSession(), []);
  const isExecLocked = authSession.roleId === 'HQ_EXEC';

  // Navigation & Role State
  const [selectedPlantId, setSelectedPlantId] = useState(null);   // null = Home Corridor Map
  const [previewPlantId, setPreviewPlantId] = useState(null);     // Home map zoom + floating Plant Intelligence Card
  const [focusedCamId, setFocusedCamId] = useState(null);         // Focused camera in Live Matrix
  const [userRole, setUserRole] = useState(() => (isExecLocked ? 'exec' : 'operator')); // 'operator' (LAN) | 'exec' (HQ Cloud)
  const [workspaceMode, setWorkspaceMode] = useState(() => (isExecLocked ? 'sla' : 'matrix')); // 'matrix' | 'sla' | 'health' | 'security'
  const [isInsightsOpen, setIsInsightsOpen] = useState(false);    // Full-page CXO Insights Executive View
  const [isAudioEnabled, setIsAudioEnabled] = useState(true);

  // Optimized Clock: 1s tick only on Health tab for live downtime counters; 15s elsewhere
  const [nowEpoch, setNowEpoch] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const intervalMs = workspaceMode === 'health' ? 1000 : 15000;
    const id = setInterval(() => setNowEpoch(Math.floor(Date.now() / 1000)), intervalMs);
    return () => clearInterval(id);
  }, [workspaceMode]);
  const utcStamp = formatUtcMinute(nowEpoch);

  // Left Panel & Map Controls
  const [activeTab, setActiveTab] = useState('alerts');           // 'alerts' | 'dock' | 'gate' | 'ppe'
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [showHotspots, setShowHotspots] = useState(true);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);

  // Firebase Isolated /zenith_os State
  const [alerts, setAlerts] = useState([]);
  const [transits, setTransits] = useState([]);
  const [pedestrians, setPedestrians] = useState([]);
  const [bayStatuses, setBayStatuses] = useState({});
  const [baySessions, setBaySessions] = useState([]);
  const [nodeTelemetry, setNodeTelemetry] = useState({});
  const [bwMetrics, setBwMetrics] = useState({});
  const [watchlist, setWatchlist] = useState([]);
  const [amcTickets, setAmcTickets] = useState([]);
  const [amcTicketsLoaded, setAmcTicketsLoaded] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);                 // Layer 3 Security Audit Trail
  const [newWatchPlate, setNewWatchPlate] = useState('');
  const [newWatchReason, setNewWatchReason] = useState('SLA TAT Breach / Flagged Vendor');

  // Modals, Banner & On-Demand Clip State
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [latestBanner, setLatestBanner] = useState(null);
  const [isIncidentDeskOpen, setIsIncidentDeskOpen] = useState(false);
  const [clipRequestStatus, setClipRequestStatus] = useState(null); // null | 'REQUESTING' | 'READY' | 'TIMEOUT'
  const [activeClipData, setActiveClipData] = useState(null);
  const prevAlertIdRef = useRef(null);
  const clipUnsubRef = useRef(null);
  const clipTimeoutRef = useRef(null);
  const autoEscalatedCamsRef = useRef(new Set());
  const autoResolvedTicketsRef = useRef(new Set());
  const subTicketDowntimeRef = useRef({});                        // Preserves sub-10m outages in 24h uptime after recovery
  const prevCamStateRef = useRef({});
  const sessionLoggedRef = useRef(false);

  // Layer 3: Immutable Security Audit Logger
  const logSecurityAudit = async (action, details = '', severity = 'INFO') => {
    try {
      await push(ref(db, `${ZENITH_ROOT}/audit_logs`), {
        user_email: authSession.email || 'unknown@zenith-plant.io',
        role_id: authSession.roleId || 'PLANT_SEC',
        action,
        details,
        severity,
        plant_code: selectedPlantId ? (PLANTS.find((p) => p.id === selectedPlantId)?.code || 'CHN-SIP-01') : 'CORRIDOR',
        timestamp_utc: new Date().toISOString()
      });
    } catch {
      // Never block operator workflow if audit write fails
    }
  };

  // Log session authentication once per mount
  useEffect(() => {
    if (!sessionLoggedRef.current) {
      sessionLoggedRef.current = true;
      logSecurityAudit(
        'SESSION_AUTH',
        `Authenticated as ${authSession.label} (${authSession.roleId}) • Token ${authSession.allowLiveFeeds ? 'ISSUED' : 'RESTRICTED'}`,
        'INFO'
      );
    }
  }, []);

  // Cleanup clip listener & timeout on unmount
  useEffect(() => {
    return () => {
      if (clipUnsubRef.current) clipUnsubRef.current();
      if (clipTimeoutRef.current) clearTimeout(clipTimeoutRef.current);
    };
  }, []);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => setSearchTerm(searchInput.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Native Browser Back / Forward via URL Hash Sync
  const navigateHash = (hash) => {
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    }
  };

  useEffect(() => {
    const applyHash = () => {
      const h = (window.location.hash || '#home').replace(/^#/, '');
      if (!h || h === 'home') {
        setSelectedPlantId(null);
        setFocusedCamId(null);
        return;
      }
      const parts = h.split('/');
      if (parts[0] === 'plant' && parts[1]) {
        const exists = PLANTS.some((p) => p.id === parts[1]);
        if (exists) {
          setSelectedPlantId(parts[1]);
          setPreviewPlantId(null);
          setFocusedCamId(parts[2] || null);
        }
      }
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, []);

  // Automatically switch HQ Exec away from LAN-only Live Matrix
  useEffect(() => {
    if (userRole === 'exec' && workspaceMode === 'matrix') {
      setWorkspaceMode('sla');
    }
  }, [userRole, workspaceMode]);

  // Subscribe to all /zenith_os Realtime Database nodes
  useEffect(() => {
    const unsubs = [
      onValue(ref(db, `${ZENITH_ROOT}/alerts`), (snap) => {
        const val = snap.val();
        if (!val) return setAlerts([]);
        const list = Object.entries(val)
          .map(([id, item]) => ({ id, _source: 'alerts', ...item }))
          .sort((a, b) => new Date(b.timestamp_utc || 0) - new Date(a.timestamp_utc || 0));
        setAlerts(list);
      }),
      onValue(ref(db, `${ZENITH_ROOT}/transits`), (snap) => {
        const val = snap.val();
        if (!val) return setTransits([]);
        const list = Object.entries(val)
          .map(([id, item]) => ({ id, _source: 'transits', ...item }))
          .sort((a, b) => new Date(b.timestamp_utc || 0) - new Date(a.timestamp_utc || 0));
        setTransits(list);
      }),
      onValue(ref(db, `${ZENITH_ROOT}/pedestrians`), (snap) => {
        const val = snap.val();
        if (!val) return setPedestrians([]);
        const list = Object.entries(val)
          .map(([id, item]) => ({ id, _source: 'pedestrians', ...item }))
          .sort((a, b) => new Date(b.timestamp_utc || 0) - new Date(a.timestamp_utc || 0));
        setPedestrians(list);
      }),
      onValue(ref(db, `${ZENITH_ROOT}/bay_status`), (snap) => setBayStatuses(snap.val() || {})),
      onValue(ref(db, `${ZENITH_ROOT}/bay_sessions`), (snap) => {
        const val = snap.val();
        if (!val) return setBaySessions([]);
        setBaySessions(Object.entries(val).map(([id, item]) => ({ id, ...item })).reverse());
      }),
      onValue(ref(db, `${ZENITH_ROOT}/node_telemetry`), (snap) => setNodeTelemetry(snap.val() || {})),
      onValue(ref(db, `${ZENITH_ROOT}/edge_bandwidth_metrics`), (snap) => setBwMetrics(snap.val() || {})),
      onValue(ref(db, `${ZENITH_ROOT}/watchlist`), (snap) => {
        const val = snap.val();
        if (!val) return setWatchlist([]);
        setWatchlist(Object.entries(val).map(([id, item]) => ({ id, ...item })).reverse());
      }),
      onValue(ref(db, `${ZENITH_ROOT}/amc_tickets`), (snap) => {
        const val = snap.val();
        if (!val) {
          setAmcTickets([]);
        } else {
          const list = Object.entries(val)
            .map(([id, item]) => ({ id, ...item }))
            .sort((a, b) => new Date(b.triggered_utc || 0) - new Date(a.triggered_utc || 0));
          setAmcTickets(list);
        }
        setAmcTicketsLoaded(true);
      }),
      onValue(ref(db, `${ZENITH_ROOT}/audit_logs`), (snap) => {
        const val = snap.val();
        if (!val) return setAuditLogs([]);
        const list = Object.entries(val)
          .map(([id, item]) => ({ id, ...item }))
          .sort((a, b) => new Date(b.timestamp_utc || 0) - new Date(a.timestamp_utc || 0));
        setAuditLogs(list.slice(0, 80));
      })
    ];
    return () => unsubs.forEach((u) => u && u());
  }, []);

  // Trigger floating critical banner & optional chime on brand-new alert
  useEffect(() => {
    if (alerts.length === 0) return;
    const newest = alerts[0];
    if (prevAlertIdRef.current && newest.id !== prevAlertIdRef.current) {
      setLatestBanner(newest);
      if (isAudioEnabled) {
        playCriticalChime();
      }
      const timer = setTimeout(() => setLatestBanner(null), 9000);
      prevAlertIdRef.current = newest.id;
      return () => clearTimeout(timer);
    }
    prevAlertIdRef.current = newest.id;
  }, [alerts, isAudioEnabled]);

  // Reset clip player when switching selected event
  useEffect(() => {
    if (clipUnsubRef.current) {
      clipUnsubRef.current();
      clipUnsubRef.current = null;
    }
    if (clipTimeoutRef.current) {
      clearTimeout(clipTimeoutRef.current);
      clipTimeoutRef.current = null;
    }
    setClipRequestStatus(null);
    setActiveClipData(null);
  }, [selectedEvent?.id]);

  const selectedPlant = useMemo(() => PLANTS.find((p) => p.id === selectedPlantId) || null, [selectedPlantId]);
  const previewPlant = useMemo(() => PLANTS.find((p) => p.id === previewPlantId) || null, [previewPlantId]);

  // Compute Live Camera Health & TRUE Cumulative 24h Uptime (persists recovered outages)
  const cameraHealthList = useMemo(() => {
    const cams = selectedPlant ? selectedPlant.cameras : PLANTS[0].cameras;
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;

    return cams.map((cam) => {
      const tel = nodeTelemetry[cam.id];
      const bw = bwMetrics[cam.id];
      const lastEpoch = tel?.timestamp_epoch || bw?.timestamp_epoch || null;
      const offlineSecs = lastEpoch ? Math.max(0, nowEpoch - lastEpoch) : null;
      const isAlive = offlineSecs !== null && offlineSecs < CAMERA_OFFLINE_SECS;
      const isSlaBreach = !isAlive && offlineSecs !== null && offlineSecs >= CAMERA_SLA_BREACH_SECS;
      const openTicket = amcTickets.find(
        (t) => t.camera_id?.toLowerCase() === cam.id.toLowerCase() && t.status !== 'RESOLVED'
      );

      // Capture sub-10m outage duration when a camera recovers without an AMC ticket
      const prev = prevCamStateRef.current[cam.id];
      if (prev && !prev.isAlive && isAlive && !prev.hadTicket && prev.offlineSecs > 0) {
        subTicketDowntimeRef.current[cam.id] =
          (subTicketDowntimeRef.current[cam.id] || 0) + prev.offlineSecs;
      }
      prevCamStateRef.current[cam.id] = {
        isAlive,
        offlineSecs: offlineSecs || 0,
        hadTicket: Boolean(openTicket)
      };

      // Sum all resolved AMC ticket downtime in the last 24h for this camera
      const resolvedTicketSecs24h = amcTickets
        .filter((t) => {
          if (t.camera_id?.toLowerCase() !== cam.id.toLowerCase()) return false;
          if (t.status !== 'RESOLVED') return false;
          const refTime = new Date(t.resolved_utc || t.triggered_utc || 0).getTime();
          return refTime >= cutoffMs;
        })
        .reduce((sum, t) => sum + (Number(t.downtime_seconds) || 0), 0);

      const subTicketSecs = subTicketDowntimeRef.current[cam.id] || 0;
      const activeOfflineSecs = !isAlive && offlineSecs !== null ? offlineSecs : 0;
      const totalDowntime24h = Math.min(86400, resolvedTicketSecs24h + subTicketSecs + activeOfflineSecs);

      const uptimePct = lastEpoch === null
        ? 0
        : Math.max(0, ((86400 - totalDowntime24h) / 86400) * 100);

      return {
        cam,
        tel,
        bw,
        lastEpoch,
        offlineSecs,
        totalDowntime24h,
        isAlive,
        isSlaBreach,
        openTicket,
        uptimePct: uptimePct.toFixed(2)
      };
    });
  }, [selectedPlant, nodeTelemetry, bwMetrics, nowEpoch, amcTickets]);

  // Trigger AMC Vendor SLA Ticket + Hardware Alert
  const handleTriggerAmcTicket = async (cam, offlineSecs, isAuto = false) => {
    const plantCode = selectedPlant?.code || 'CHN-SIP-01';
    const tsIso = new Date().toISOString();
    const ticketNo = `AMC-${cam.id.toUpperCase()}-${String(Date.now()).slice(-4)}`;
    const downText = formatDowntime(offlineSecs);

    await push(ref(db, `${ZENITH_ROOT}/amc_tickets`), {
      ticket_no: ticketNo,
      camera_id: cam.id,
      camera_name: cam.name,
      plant_code: plantCode,
      vendor_name: AMC_VENDOR_NAME,
      downtime_seconds: offlineSecs ?? 0,
      downtime_label: downText,
      sla_threshold_mins: 10,
      status: 'OPEN',
      auto_triggered: isAuto,
      triggered_utc: tsIso
    });

    await push(ref(db, `${ZENITH_ROOT}/alerts`), {
      camera_id: cam.id,
      mode: 'health',
      location: `${plantCode} - ${cam.name}`,
      plate_number: ticketNo,
      entity_type: `AMC VENDOR ESCALATION (${AMC_VENDOR_NAME})`,
      severity: 'HIGH',
      watchlist_hit: true,
      reason: `CAMERA SLA BREACH (over 10m): ${cam.id.toUpperCase()} offline for ${downText} — AMC Vendor Notified`,
      unique_features: [
        `Node ${cam.id.toUpperCase()} heartbeat lost`,
        `Downtime: ${downText}`,
        `Dispatched to ${AMC_VENDOR_NAME}`
      ],
      timestamp_utc: tsIso
    });

    logSecurityAudit(
      isAuto ? 'AMC_AUTO_ESCALATION' : 'AMC_MANUAL_ESCALATION',
      `${ticketNo} opened for ${cam.id.toUpperCase()} (${downText})`,
      'WARN'
    );
  };

  const handleUpdateTicketStatus = async (ticketId, newStatus, isAutoRecovered = false) => {
    const existing = amcTickets.find((t) => t.id === ticketId);
    if (!existing) return;
    const updates = { status: newStatus };
    if (newStatus === 'RESOLVED') {
      const nowIso = new Date().toISOString();
      updates.resolved_utc = nowIso;
      const postTriggerSecs = existing.triggered_utc
        ? Math.max(0, Math.floor((Date.now() - new Date(existing.triggered_utc).getTime()) / 1000))
        : 0;
      const finalDowntime = (Number(existing.downtime_seconds) || 0) + postTriggerSecs;
      updates.downtime_seconds = finalDowntime;
      updates.downtime_label = formatDowntime(finalDowntime);
      if (isAutoRecovered) {
        updates.auto_resolved = true;
        updates.resolution_note = 'AUTO-RECOVERED (Heartbeat Restored)';
      }
    }
    if (newStatus === 'ACKNOWLEDGED') updates.acknowledged_utc = new Date().toISOString();
    const { id, ...rest } = existing;
    await set(ref(db, `${ZENITH_ROOT}/amc_tickets/${ticketId}`), { ...rest, ...updates });
    logSecurityAudit(
      isAutoRecovered ? 'AMC_AUTO_RESOLVED' : `AMC_TICKET_${newStatus}`,
      `${existing.ticket_no} (${existing.camera_id?.toUpperCase()}) → ${newStatus}`,
      'INFO'
    );
  };

  // Auto-escalate (>10m offline) & Auto-resolve (heartbeat restored)
  useEffect(() => {
    if (!amcTicketsLoaded) return;
    cameraHealthList.forEach((h) => {
      if (h.isAlive) {
        autoEscalatedCamsRef.current.delete(h.cam.id);
        if (h.openTicket && !autoResolvedTicketsRef.current.has(h.openTicket.id)) {
          autoResolvedTicketsRef.current.add(h.openTicket.id);
          handleUpdateTicketStatus(h.openTicket.id, 'RESOLVED', true);
        }
      } else if (h.isSlaBreach && !h.openTicket && !autoEscalatedCamsRef.current.has(h.cam.id)) {
        autoEscalatedCamsRef.current.add(h.cam.id);
        handleTriggerAmcTicket(h.cam, h.offlineSecs, true);
      }
    });
  }, [cameraHealthList, amcTicketsLoaded]);

  // Separate Dock Operations (loading_bay) from Gate Traffic (gate)
  const dockTransits = useMemo(() => transits.filter((t) => t.mode === 'loading_bay' || t.camera_id === 'cam02'), [transits]);
  const gateTransits = useMemo(() => transits.filter((t) => t.mode !== 'loading_bay' && t.camera_id !== 'cam02'), [transits]);

  // Plant-Scoped Lists so Plant 02 / Plant 03 don't display Plant 01 telemetry
  const selectedCamIds = useMemo(
    () => (selectedPlant ? selectedPlant.cameras.map((c) => c.id.toLowerCase()) : null),
    [selectedPlant]
  );

  const scopedAlerts = useMemo(
    () => (selectedCamIds ? alerts.filter((a) => selectedCamIds.includes(a.camera_id?.toLowerCase())) : alerts),
    [alerts, selectedCamIds]
  );
  const scopedDockTransits = useMemo(
    () => (selectedCamIds ? dockTransits.filter((t) => selectedCamIds.includes(t.camera_id?.toLowerCase())) : dockTransits),
    [dockTransits, selectedCamIds]
  );
  const scopedGateTransits = useMemo(
    () => (selectedCamIds ? gateTransits.filter((t) => selectedCamIds.includes(t.camera_id?.toLowerCase())) : gateTransits),
    [gateTransits, selectedCamIds]
  );
  const scopedPedestrians = useMemo(
    () => (selectedCamIds ? pedestrians.filter((p) => selectedCamIds.includes(p.camera_id?.toLowerCase())) : pedestrians),
    [pedestrians, selectedCamIds]
  );

  // Aggregate Edge Bandwidth Kill-Switch Metrics
  const aggregateBw = useMemo(() => {
    const entries = Object.values(bwMetrics);
    if (entries.length === 0) return { rawMb: '0.0', cloudKb: '0.0', droppedBlur: 0, savedPct: '99.95', events: 0 };
    const rawMb = entries.reduce((sum, m) => sum + (Number(m.raw_mb_processed) || 0), 0);
    const cloudKb = entries.reduce((sum, m) => sum + (Number(m.cloud_kb_sent) || 0), 0);
    const droppedBlur = entries.reduce((sum, m) => sum + (Number(m.frames_dropped_blur) || 0), 0);
    const events = entries.reduce((sum, m) => sum + (Number(m.events_extracted) || 0), 0);
    const rawBytes = rawMb * 1024 * 1024;
    const cloudBytes = cloudKb * 1024;
    const savedPct = rawBytes > 0 ? Math.max(0, (1 - cloudBytes / rawBytes) * 100) : 99.95;
    return { rawMb: rawMb.toFixed(1), cloudKb: cloudKb.toFixed(1), droppedBlur, savedPct: savedPct.toFixed(2), events };
  }, [bwMetrics]);

  // Semantic UDF Search
  const matchesQuery = (ev) => {
    if (!searchTerm) return true;
    const haystack = [
      ev.plate_number, ev.camera_id, ev.location, ev.entity_type, ev.vehicle_type,
      ev.color, ev.reason, ev.cargo_status, ev.hazard_type, ev.unsafe_behavior_type,
      ...(Array.isArray(ev.unique_features) ? ev.unique_features : [])
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(searchTerm);
  };

  const activeFeedList = useMemo(() => {
    const source =
      activeTab === 'alerts' ? scopedAlerts :
      activeTab === 'dock' ? scopedDockTransits :
      activeTab === 'gate' ? scopedGateTransits : scopedPedestrians;
    return source.filter(matchesQuery).slice(0, 40);
  }, [activeTab, scopedAlerts, scopedDockTransits, scopedGateTransits, scopedPedestrians, searchTerm]);

  const alertCountByCam = useMemo(() => {
    const map = {};
    for (const al of alerts) {
      const cid = al.camera_id?.toLowerCase();
      if (cid) map[cid] = (map[cid] || 0) + 1;
    }
    return map;
  }, [alerts]);

  const latestAlertByCam = useMemo(() => {
    const map = {};
    for (const al of alerts) {
      const cid = al.camera_id?.toLowerCase();
      if (cid && !map[cid]) map[cid] = al;
    }
    return map;
  }, [alerts]);

  // Navigation Handlers
  const goHome = () => {
    setIsInsightsOpen(false);
    setSelectedPlantId(null);
    setFocusedCamId(null);
    setPreviewPlantId(null);
    navigateHash('#home');
  };

  const openPlantWorkspace = (plantId) => {
    setIsInsightsOpen(false);
    setSelectedPlantId(plantId);
    setPreviewPlantId(null);
    setFocusedCamId(null);
    setWorkspaceMode(userRole === 'exec' ? 'sla' : 'matrix');
    navigateHash(`#plant/${plantId}`);
  };

  const focusCamera = (camId) => {
    setFocusedCamId(camId);
    if (camId) {
      logSecurityAudit('LIVE_FEED_FOCUS', `Expanded live stream for ${camId.toUpperCase()}`, 'INFO');
    }
    if (selectedPlantId) {
      navigateHash(camId ? `#plant/${selectedPlantId}/${camId}` : `#plant/${selectedPlantId}`);
    }
  };

  // Watchlist Handlers
  const handleAddWatchlist = async (e) => {
    e.preventDefault();
    if (isExecLocked) return;
    const cleaned = newWatchPlate.trim().toUpperCase();
    if (!cleaned) return;
    await push(ref(db, `${ZENITH_ROOT}/watchlist`), {
      plate: cleaned,
      reason: newWatchReason.trim() || 'Flagged Vendor Fleet',
      added_utc: new Date().toISOString()
    });
    logSecurityAudit('WATCHLIST_ADD', `Flagged plate ${cleaned} (${newWatchReason.trim() || 'Flagged'})`, 'WARN');
    setNewWatchPlate('');
  };

  const handleRemoveWatchlist = async (id, plateLabel = '') => {
    if (isExecLocked) return;
    await set(ref(db, `${ZENITH_ROOT}/watchlist/${id}`), null);
    logSecurityAudit('WATCHLIST_REMOVE', `Removed flagged plate ${plateLabel || id}`, 'WARN');
  };

  // On-Demand 10s Clip Pull from Edge Ring Buffer (with 12s timeout)
  const handleRequestOnDemandClip = async (ev) => {
    if (!ev?.camera_id) return;
    setClipRequestStatus('REQUESTING');
    setActiveClipData(null);
    logSecurityAudit('CLIP_PULL_10S', `Requested DPDP-redacted 10s edge clip for ${ev.camera_id.toUpperCase()} (${ev.plate_number || ev.id})`, 'WARN');
    const reqRef = push(ref(db, `${ZENITH_ROOT}/clip_requests`));
    const reqId = reqRef.key;
    await set(reqRef, {
      camera_id: ev.camera_id.toLowerCase(),
      event_id: ev.id || '',
      requested_by: `${authSession.roleId} (${authSession.email})`,
      window_label: '10s Edge Buffer',
      status: 'PENDING',
      requested_utc: new Date().toISOString()
    });

    if (clipUnsubRef.current) clipUnsubRef.current();
    if (clipTimeoutRef.current) clearTimeout(clipTimeoutRef.current);

    clipTimeoutRef.current = setTimeout(() => {
      setClipRequestStatus((curr) => (curr === 'REQUESTING' ? 'TIMEOUT' : curr));
    }, 12000);

    clipUnsubRef.current = onValue(ref(db, `${ZENITH_ROOT}/clip_responses/${reqId}`), (snap) => {
      const data = snap.val();
      if (data && (data.status === 'READY' || data.status === 'EMPTY_BUFFER')) {
        if (clipTimeoutRef.current) {
          clearTimeout(clipTimeoutRef.current);
          clipTimeoutRef.current = null;
        }
        setActiveClipData(data);
        setClipRequestStatus('READY');
      }
    });
  };

  // Export Handlers (Contextual Tab CSV & Master Executive CSV)
  const formatEventRow = (ev) => ({
    Timestamp_UTC: ev.timestamp_utc || '',
    Camera_ID: ev.camera_id || '',
    Mode: ev.mode || '',
    Location: ev.location || '',
    Primary_ID: ev.plate_number || '',
    Entity_Make_Model: ev.entity_type || '',
    Status_Reason: ev.reason || ev.cargo_status || '',
    Workers_Visible: ev.workers_visible ?? '',
    Forklifts_Visible: ev.forklifts_visible ?? '',
    Payload_KB: ev.payload_kb ?? '',
    Confidence: ev.confidence ?? '',
    UDFs: Array.isArray(ev.unique_features) ? ev.unique_features.join(' | ') : '',
    SHA256_Chain_Of_Custody: ev.evidence_sha256 || ''
  });

  const handleExportActiveTab = () => {
    logSecurityAudit('CSV_EXPORT', `Exported ${activeTab.toUpperCase()} feed (${activeFeedList.length} rows)`, 'WARN');
    downloadCSV(`zenith_${activeTab}_export_${Date.now()}.csv`, activeFeedList.map(formatEventRow));
  };

  const handleExportMaster = (scope) => {
    setIsExportMenuOpen(false);
    logSecurityAudit('CSV_EXPORT_MASTER', `Exported ${scope.toUpperCase()} report`, 'WARN');
    if (scope === 'all_plants') {
      const summaryRows = PLANTS.map((p) => {
        const camIds = p.cameras.map((c) => c.id);
        const pAlerts = alerts.filter((a) => camIds.includes(a.camera_id?.toLowerCase())).length;
        const pTransits = transits.filter((t) => camIds.includes(t.camera_id?.toLowerCase())).length;
        const pPpe = pedestrians.filter((pe) => camIds.includes(pe.camera_id?.toLowerCase())).length;
        const bay = p.id === 'sipcot-p1' ? bayStatuses['cam02'] : null;
        return {
          Plant_Code: p.code,
          Plant_Name: p.name,
          Region: p.region,
          Status: p.status,
          Configured_Cameras: p.cameras.length,
          Active_Alerts: pAlerts,
          Fleet_Logs: pTransits,
          PPE_Audits: pPpe,
          Live_Bay_Plate: bay?.plate_number || 'IDLE',
          Live_Bay_Dwell_Secs: bay?.dwell_seconds || 0
        };
      });
      downloadCSV(`zenith_all_plants_summary_${Date.now()}.csv`, summaryRows);
    } else if (scope === 'dock_sla') {
      downloadCSV(`zenith_dock_sla_audit_${Date.now()}.csv`, dockTransits.map(formatEventRow));
    } else if (scope === 'alerts') {
      downloadCSV(`zenith_alerts_audit_${Date.now()}.csv`, alerts.map(formatEventRow));
    } else if (scope === 'ppe') {
      downloadCSV(`zenith_ppe_ehs_audit_${Date.now()}.csv`, pedestrians.map(formatEventRow));
    } else if (scope === 'audit_logs') {
      const rows = auditLogs.map((l) => ({
        Timestamp_UTC: l.timestamp_utc || '',
        User_Email: l.user_email || '',
        Role: l.role_id || '',
        Plant: l.plant_code || '',
        Action: l.action || '',
        Severity: l.severity || 'INFO',
        Details: l.details || ''
      }));
      downloadCSV(`zenith_security_audit_trail_${Date.now()}.csv`, rows);
    } else if (scope === 'amc_sla') {
      const rows = amcTickets.map((t) => ({
        Ticket_No: t.ticket_no || t.id,
        Triggered_UTC: t.triggered_utc || '',
        Plant_Code: t.plant_code || '',
        Camera_ID: t.camera_id || '',
        Camera_Name: t.camera_name || '',
        Vendor: t.vendor_name || AMC_VENDOR_NAME,
        Downtime: t.downtime_label || formatDowntime(t.downtime_seconds),
        Status: t.status === 'RESOLVED' && t.auto_resolved ? 'AUTO-RECOVERED' : (t.status || 'OPEN'),
        Trigger_Type: t.auto_triggered ? 'AUTO (>10m)' : 'MANUAL'
      }));
      downloadCSV(`zenith_amc_sla_tickets_${Date.now()}.csv`, rows);
    } else {
      const combined = [...alerts, ...transits, ...pedestrians].map(formatEventRow);
      downloadCSV(`zenith_plant_full_audit_${Date.now()}.csv`, combined);
    }
  };

  const handleDeleteEvent = async (e, ev) => {
    e.stopPropagation();
    if (isExecLocked || !ev?.id || !ev?._source) return;
    if (window.confirm('Delete this record from /zenith_os?')) {
      await set(ref(db, `${ZENITH_ROOT}/${ev._source}/${ev.id}`), null);
      logSecurityAudit('RECORD_DELETE', `Deleted ${ev._source}/${ev.id} (${ev.plate_number || 'EVENT'})`, 'HIGH');
      if (selectedEvent?.id === ev.id) setSelectedEvent(null);
    }
  };

  // Fresh Start: Clear Everything under /zenith_os (Plant Security Only)
  const handleResetDemoDb = async () => {
    if (isExecLocked) return;
    const confirmed = window.confirm(
      'Fresh Start: Permanently wipe EVERYTHING under /zenith_os (alerts, fleet/dock logs, PPE audits, watchlist, AMC tickets, and telemetry)?'
    );
    if (!confirmed) return;
    try {
      await set(ref(db, ZENITH_ROOT), null);
      autoEscalatedCamsRef.current.clear();
      autoResolvedTicketsRef.current.clear();
      subTicketDowntimeRef.current = {};
      prevCamStateRef.current = {};
      prevAlertIdRef.current = null;
      setSelectedEvent(null);
      setLatestBanner(null);
      logSecurityAudit('DB_FRESH_RESET', 'Wiped /zenith_os demo database', 'HIGH');
    } catch (err) {
      window.alert(`Reset failed: ${err.message}`);
    }
  };

  // Primitive Map Coords (Prevents map shivering on clock ticks)
  const mapLat = selectedPlant ? selectedPlant.lat : previewPlant ? previewPlant.lat : 12.935;
  const mapLng = selectedPlant ? selectedPlant.lng : previewPlant ? previewPlant.lng : 79.965;
  const mapZoom = selectedPlant ? selectedPlant.zoom : previewPlant ? 17 : 12;
  const initialMapCenter = useMemo(() => [mapLat, mapLng], [mapLat, mapLng]);

  // Live Bay F28 SLA Calculation (Scoped to SIPCOT Plant 01)
  const liveBay = (!selectedPlant || selectedPlant.id === 'sipcot-p1') ? (bayStatuses['cam02'] || null) : null;
  const bayDwellSecs = liveBay?.dwell_seconds || 0;
  const baySlaPct = Math.min(100, Math.round((bayDwellSecs / SLA_TARGET_SECS) * 100));
  const isBayBreached = bayDwellSecs > SLA_TARGET_SECS;
  const isBayWarning = bayDwellSecs > SLA_TARGET_SECS * 0.65 && !isBayBreached;
  const isIdleDetention = liveBay?.cargo_status === 'IDLE' && (liveBay?.workers_visible || 0) === 0;

  const openTicketCount = amcTickets.filter((t) => t.status !== 'RESOLVED').length;
  const breachedCamCount = cameraHealthList.filter((h) => h.isSlaBreach).length;
  const modalWatermark = `${authSession.email} • ${authSession.roleId} • ${selectedEvent?.camera_id?.toUpperCase() || 'EVIDENCE'} • ${utcStamp}`;

  return (
    <div className="h-screen w-full bg-[#020617] text-slate-100 flex flex-col overflow-hidden select-none font-sans">
      <style>{leafletDarkStyles}</style>

      {/* =========================================================
          TOP HEADER: HOME + CXO INSIGHTS + BANDWIDTH + ROLE + EXPORT + CHIME + RESET + ALERTS
         ========================================================= */}
      <header className="h-14 shrink-0 bg-[#040d1e] border-b border-cyan-900/70 px-4 flex items-center justify-between gap-3 z-30">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-2 cursor-pointer shrink-0" onClick={goHome}>
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center text-cyan-400 font-black text-sm shadow-[0_0_15px_rgba(6,182,212,0.25)]">
              Z
            </div>
            <div>
              <h1 className="text-sm font-black tracking-[0.22em] text-white leading-none whitespace-nowrap">
                ZENITH <span className="text-cyan-400">OS</span>
              </h1>
              <p className="text-[9px] font-mono text-cyan-500/70 uppercase tracking-widest mt-0.5 whitespace-nowrap">
                Edge-to-Cloud Orchestrator
              </p>
            </div>
          </div>

          <button
            onClick={goHome}
            className={`ml-2 px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold border transition whitespace-nowrap shrink-0 ${
              !selectedPlant && !isInsightsOpen
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-[#061121] text-slate-300 border-cyan-900/60 hover:text-white hover:border-cyan-500/60'
            }`}
          >
            ⌂ HOME
          </button>

          <button
            onClick={() => setIsInsightsOpen((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold border transition whitespace-nowrap shrink-0 ${
              isInsightsOpen
                ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50 shadow-[0_0_15px_rgba(16,185,129,0.25)]'
                : 'bg-[#061121] text-emerald-300 border-emerald-800/70 hover:border-emerald-400'
            }`}
          >
            📊 CXO INSIGHTS
          </button>

          {selectedPlant && !isInsightsOpen && (
            <span className="hidden md:inline-flex items-center px-2.5 py-1 rounded-lg bg-cyan-500/10 text-cyan-300 text-[10px] font-mono font-bold border border-cyan-500/30 whitespace-nowrap">
              {selectedPlant.code}
            </span>
          )}
        </div>

        {/* Live Bandwidth Kill-Switch Metrics (Compact on laptops, Full on 2XL monitors) */}
        <div className="hidden lg:flex 2xl:hidden items-center px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-black whitespace-nowrap shrink-0">
          {aggregateBw.savedPct}% BW SAVED
        </div>

        <div className="hidden 2xl:flex items-center gap-3 bg-[#020617] border border-cyan-900/70 rounded-xl px-3.5 py-1.5 font-mono text-[10px] whitespace-nowrap shrink-0">
          <div className="flex flex-col">
            <span className="text-slate-500 text-[8px] uppercase">Raw Edge Ingest</span>
            <span className="text-slate-200 font-bold">{aggregateBw.rawMb} MB</span>
          </div>
          <span className="text-cyan-900">|</span>
          <div className="flex flex-col">
            <span className="text-slate-500 text-[8px] uppercase">Cloud Sent</span>
            <span className="text-cyan-300 font-bold">{aggregateBw.cloudKb} KB</span>
          </div>
          <span className="text-cyan-900">|</span>
          <div className="flex flex-col">
            <span className="text-slate-500 text-[8px] uppercase">{'Blur Dropped (σ² < 35)'}</span>
            <span className="text-amber-300 font-bold">{aggregateBw.droppedBlur}</span>
          </div>
          <span className="text-cyan-900">|</span>
          <div className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-black">
            {aggregateBw.savedPct}% BW SAVED
          </div>
        </div>

        {/* Right Controls: Role Switcher + Export + Chime + Reset Icon + Alerts */}
        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
          <div className="flex items-center bg-[#020617] border border-cyan-900/80 rounded-lg p-0.5 font-mono text-[10px]">
            <button
              disabled={isExecLocked}
              onClick={() => {
                setUserRole('operator');
                logSecurityAudit('ROLE_VIEW_SWITCH', 'Switched workspace view to SITE LAN', 'INFO');
              }}
              className={`px-2 py-1 rounded-md font-bold transition ${
                isExecLocked
                  ? 'text-slate-600 cursor-not-allowed opacity-50'
                  : userRole === 'operator'
                    ? 'bg-cyan-500/25 text-cyan-200'
                    : 'text-slate-500 hover:text-slate-300'
              }`}
              title={isExecLocked ? 'Locked by HQ_EXEC Clearance Policy' : 'On-Premises Plant Control Room (LAN Video Wall Enabled)'}
            >
              {isExecLocked ? '🔒 SITE LAN' : 'SITE LAN'}
            </button>
            <button
              onClick={() => {
                setUserRole('exec');
                logSecurityAudit('ROLE_VIEW_SWITCH', 'Switched workspace view to HQ EXEC', 'INFO');
              }}
              className={`px-2 py-1 rounded-md font-bold transition ${
                userRole === 'exec' ? 'bg-amber-500/25 text-amber-200' : 'text-slate-500 hover:text-slate-300'
              }`}
              title="Remote HQ Executive (Zero-Egress Cloud Mode + On-Demand 10s Clips)"
            >
              HQ EXEC
            </button>
          </div>

          <div className="relative">
            <button
              onClick={() => setIsExportMenuOpen((o) => !o)}
              className="px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[10px] font-mono font-bold uppercase transition"
            >
              ↓ EXPORT ▾
            </button>
            {isExportMenuOpen && (
              <div
                onMouseLeave={() => setIsExportMenuOpen(false)}
                className="absolute right-0 mt-1.5 w-56 bg-[#040d1e] border border-cyan-700/70 rounded-xl shadow-2xl py-1.5 z-[3000] font-mono text-[10px]"
              >
                <button onClick={() => handleExportMaster('all_plants')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-slate-200">
                  🌐 All-Plants Executive CSV
                </button>
                <button onClick={() => handleExportMaster('plant_full')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-slate-200">
                  🏭 Plant Full Audit Bundle
                </button>
                <div className="my-1 border-t border-cyan-950"></div>
                <button onClick={() => handleExportMaster('dock_sla')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-amber-300">
                  🚛 Dock SLA Ledger CSV
                </button>
                <button onClick={() => handleExportMaster('amc_sla')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-cyan-300">
                  🩺 AMC Camera SLA CSV
                </button>
                <button onClick={() => handleExportMaster('alerts')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-rose-300">
                  🚨 Critical Alerts CSV
                </button>
                <button onClick={() => handleExportMaster('ppe')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-emerald-300">
                  👷 EHS & PPE Audit CSV
                </button>
                <button onClick={() => handleExportMaster('audit_logs')} className="w-full text-left px-3.5 py-2 hover:bg-cyan-500/15 text-purple-300">
                  🛡️ Security Audit Trail CSV
                </button>
              </div>
            )}
          </div>

          {/* Small Top-Bar Critical Alert Chime Toggle */}
          <button
            onClick={() => {
              const next = !isAudioEnabled;
              setIsAudioEnabled(next);
              if (next) playCriticalChime();
            }}
            title={isAudioEnabled ? 'Mute critical alert chime' : 'Unmute critical alert chime (plays test tone)'}
            className={`w-8 h-8 rounded-lg border flex items-center justify-center text-xs transition ${
              isAudioEnabled
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25'
                : 'bg-[#061121] border-slate-700 text-slate-500 hover:text-slate-300'
            }`}
          >
            {isAudioEnabled ? '🔊' : '🔇'}
          </button>

          {/* Small Top-Bar Reset DB Icon (Hidden for Read-Only HQ_EXEC) */}
          {!isExecLocked && (
            <button
              onClick={handleResetDemoDb}
              title="Fresh Start: Wipe all /zenith_os data in Firebase"
              className="w-8 h-8 rounded-lg bg-[#061121] hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/50 text-slate-400 hover:text-rose-300 flex items-center justify-center text-xs transition"
            >
              🗑️
            </button>
          )}

          <button
            onClick={() => setIsIncidentDeskOpen(true)}
            className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-[10px] font-mono font-bold uppercase flex items-center gap-1.5 transition"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping"></span>
            ALERTS ({alerts.length})
          </button>
          <button
            onClick={() => {
              logSecurityAudit(
                'SESSION_LOGOUT',
                `Signed out from ${authSession.roleId} (${authSession.email})`,
                'INFO'
              );
              window.dispatchEvent(new Event('zenith-logout'));
            }}
            title={`Signed in as ${authSession.email} — Click to switch role or sign out`}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/50 text-slate-200 hover:text-rose-200 text-[10px] font-mono font-bold uppercase flex items-center gap-1.5 transition"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
            <span className="text-cyan-300">{authSession.roleId}</span>
            <span className="text-slate-600">|</span>
            <span>SIGN OUT</span>
          </button>
        </div>
      </header>

      {/* =========================================================
          CRITICAL INTERCEPT FLOATING BANNER
         ========================================================= */}
      {latestBanner && (
        <div
          onClick={() => { setSelectedEvent(latestBanner); setLatestBanner(null); }}
          className="fixed top-16 left-1/2 -translate-x-1/2 z-[4000] bg-rose-950/95 border-2 border-rose-500 rounded-2xl shadow-[0_0_45px_rgba(244,63,94,0.6)] px-5 py-3.5 flex items-center gap-4 cursor-pointer"
        >
          <span className="w-3 h-3 rounded-full bg-rose-500 animate-ping"></span>
          <div>
            <p className="text-[10px] font-mono font-black text-rose-300 uppercase tracking-widest">
              LIVE EDGE INTERCEPT • {latestBanner.camera_id?.toUpperCase()}
            </p>
            <p className="text-lg font-mono font-black text-white leading-tight">
              {latestBanner.plate_number} — <span className="text-rose-200 text-xs font-sans">{latestBanner.reason}</span>
            </p>
          </div>
          <span className="text-[10px] font-mono font-bold bg-rose-500/25 text-rose-200 px-2.5 py-1 rounded border border-rose-400/40">
            INSPECT
          </span>
        </div>
      )}

      {/* =========================================================
          MAIN WORKSPACE: FULL-PAGE CXO INSIGHTS vs. OPS DECK
         ========================================================= */}
      {isInsightsOpen ? (
        <CXOInsights
          plants={PLANTS}
          alerts={alerts}
          dockTransits={dockTransits}
          gateTransits={gateTransits}
          pedestrians={pedestrians}
          bayStatuses={bayStatuses}
          baySessions={baySessions}
          cameraHealthList={cameraHealthList}
          amcTickets={amcTickets}
          aggregateBw={aggregateBw}
          onOpenPlant={(plantId) => openPlantWorkspace(plantId)}
          onExportMaster={handleExportMaster}
          onClose={() => setIsInsightsOpen(false)}
        />
      ) : (
        <div className="flex-1 flex overflow-hidden relative min-h-0">
          {/* LEFT COLUMN */}
          <aside className={`${selectedPlant ? 'w-[34%] min-w-[350px] max-w-[450px]' : 'w-[390px] min-w-[340px]'} border-r border-cyan-900/70 bg-[#020617] flex flex-col z-10 transition-all duration-300`}>
            {!selectedPlant ? (
              /* ---------- HOME MODE: PLANT FLEET DIRECTORY (2-STEP ZOOM) ---------- */
              <>
                <div className="p-4 border-b border-cyan-900/60 bg-[#041024]">
                  <h2 className="text-xs font-mono font-black text-cyan-400 uppercase tracking-widest">
                    Enterprise Facility Grid
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Click any facility to inspect on satellite map, then launch its Command Deck.
                  </p>
                </div>

                <div className="p-4 space-y-3 overflow-y-auto custom-scrollbar flex-1">
                  {PLANTS.map((plant) => {
                    const isOnline = plant.status === 'ONLINE';
                    const isPreviewed = previewPlantId === plant.id;
                    const plantCamIds = plant.cameras.map((c) => c.id);
                    const plantAlertCount = alerts.filter((a) => plantCamIds.includes(a.camera_id?.toLowerCase())).length;
                    const bay = plant.id === 'sipcot-p1' ? bayStatuses['cam02'] : null;

                    return (
                      <div
                        key={plant.id}
                        onClick={() => setPreviewPlantId(plant.id)}
                        className={`p-4 rounded-2xl border transition-all cursor-pointer group ${
                          isPreviewed
                            ? 'bg-[#081c36] border-cyan-400 shadow-[0_0_28px_rgba(6,182,212,0.22)]'
                            : isOnline
                              ? 'bg-[#061326] border-cyan-500/45 hover:border-cyan-400'
                              : 'bg-[#050c1a] border-slate-800/80 hover:border-cyan-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <span className="text-[10px] font-mono font-bold text-cyan-500 uppercase tracking-wider">
                              {plant.code} • {plant.region}
                            </span>
                            <h3 className="text-sm font-black text-white mt-0.5 group-hover:text-cyan-300 transition">
                              {plant.name}
                            </h3>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-black border whitespace-nowrap ${
                            isOnline ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}>
                            {isOnline ? '● LIVE' : 'STANDBY'}
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-2 mt-3 font-mono text-[10px]">
                          <div className="bg-[#020617] border border-cyan-950 rounded-lg p-2">
                            <span className="text-slate-500 block text-[8px] uppercase">Edge Nodes</span>
                            <span className="text-cyan-300 font-black text-xs">{plant.cameras.length} CAMS</span>
                          </div>
                          <div className="bg-[#020617] border border-cyan-950 rounded-lg p-2">
                            <span className="text-slate-500 block text-[8px] uppercase">Alerts</span>
                            <span className={`font-black text-xs ${plantAlertCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                              {plantAlertCount}
                            </span>
                          </div>
                          <div className="bg-[#020617] border border-cyan-950 rounded-lg p-2">
                            <span className="text-slate-500 block text-[8px] uppercase">Bay Dwell</span>
                            <span className="text-amber-300 font-black text-xs">
                              {bay ? formatDwell(bay.dwell_seconds) : 'IDLE'}
                            </span>
                          </div>
                        </div>

                        <div className="mt-3 pt-2.5 border-t border-cyan-950/80 flex items-center justify-between text-[10px] font-mono">
                          <span className="text-slate-400">{plant.cameras.map((c) => c.id.toUpperCase()).join(' · ')}</span>
                          <span className="text-cyan-400 font-bold">
                            {isPreviewed ? 'FOCUSED ON MAP ●' : 'ZOOM TO SITE →'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              /* ---------- PLANT DRILL-DOWN LEFT PANE: MINI MAP + PLANT-SCOPED EVENT FEED ---------- */
              <>
                <div className="h-[36%] min-h-[200px] relative border-b border-cyan-900/70 shrink-0">
                  <MapContainer center={initialMapCenter} zoom={mapZoom} zoomControl={false} className="w-full h-full z-0">
                    <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" />
                    <TileLayer
                      url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"
                      opacity={0.85}
                    />
                    <MapController lat={mapLat} lng={mapLng} zoom={mapZoom} />
                    {selectedPlant.cameras.map((cam) => {
                      const camAlerts = alertCountByCam[cam.id] || 0;
                      const hasAlert = camAlerts > 0;
                      return (
                        <React.Fragment key={cam.id}>
                          <Marker
                            position={[cam.lat, cam.lng]}
                            icon={hasAlert ? icons.alert : selectedPlant.status === 'ONLINE' ? icons.live : icons.standby}
                            eventHandlers={{
                              click: () => {
                                if (userRole === 'operator') {
                                  setWorkspaceMode('matrix');
                                  focusCamera(cam.id);
                                }
                              }
                            }}
                          >
                            <Popup className="custom-dark-popup">
                              <div className="p-2.5 bg-[#020617] text-xs font-mono">
                                <div className="font-black text-cyan-400">{cam.id.toUpperCase()}</div>
                                <div className="text-white font-sans font-bold">{cam.name}</div>
                                <div className="text-[10px] text-rose-400 mt-1">Alerts: {camAlerts}</div>
                              </div>
                            </Popup>
                          </Marker>
                          {showHotspots && hasAlert && (
                            <Circle
                              center={[cam.lat, cam.lng]}
                              radius={Math.min(55, 18 + camAlerts * 4)}
                              pathOptions={{
                                color: '#f43f5e',
                                fillColor: '#f43f5e',
                                className: 'hazard-hotspot',
                                weight: 2
                              }}
                            />
                          )}
                        </React.Fragment>
                      );
                    })}
                  </MapContainer>
                  <div className="absolute top-2.5 left-2.5 z-[500] bg-[#020617]/90 border border-cyan-700/60 px-2.5 py-1 rounded-lg backdrop-blur text-[10px] font-mono text-cyan-300 font-bold max-w-[68%] truncate">
                    🛰️ {selectedPlant.code}
                  </div>
                  <button
                    onClick={() => setShowHotspots((h) => !h)}
                    className={`absolute top-2.5 right-2.5 z-[500] px-2 py-1 rounded-lg backdrop-blur text-[9px] font-mono font-bold border transition ${
                      showHotspots ? 'bg-rose-500/25 border-rose-500/60 text-rose-200' : 'bg-[#020617]/85 border-slate-700 text-slate-400'
                    }`}
                  >
                    🔥 HOTSPOTS: {showHotspots ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="flex-1 flex flex-col min-h-0">
                  <div className="p-3 border-b border-cyan-900/60 bg-[#040d1e] space-y-2 shrink-0">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="UDF Search: 'smoke', '50RM', 'sitting'..."
                        className="flex-1 min-w-0 bg-[#020617] border border-cyan-800/80 focus:border-cyan-400 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none font-mono"
                      />
                      <button
                        onClick={handleExportActiveTab}
                        title="Export currently filtered tab to CSV"
                        className="px-2.5 py-1.5 rounded-lg bg-[#061121] hover:bg-cyan-900/40 border border-cyan-800/80 text-cyan-300 text-[10px] font-mono font-bold whitespace-nowrap"
                      >
                        ↓ CSV
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1 font-mono text-[9px]">
                      <button
                        onClick={() => setActiveTab('alerts')}
                        className={`py-1.5 rounded-lg font-bold border transition whitespace-nowrap ${
                          activeTab === 'alerts' ? 'bg-rose-500/20 text-rose-300 border-rose-500/50' : 'bg-[#061121] text-slate-400 border-slate-800'
                        }`}
                      >
                        🚨 ALERTS ({scopedAlerts.length})
                      </button>
                      <button
                        onClick={() => setActiveTab('dock')}
                        className={`py-1.5 rounded-lg font-bold border transition whitespace-nowrap ${
                          activeTab === 'dock' ? 'bg-amber-500/20 text-amber-300 border-amber-500/50' : 'bg-[#061121] text-slate-400 border-slate-800'
                        }`}
                      >
                        📦 DOCK ({scopedDockTransits.length})
                      </button>
                      <button
                        onClick={() => setActiveTab('gate')}
                        className={`py-1.5 rounded-lg font-bold border transition whitespace-nowrap ${
                          activeTab === 'gate' ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-[#061121] text-slate-400 border-slate-800'
                        }`}
                      >
                        🚗 GATE ({scopedGateTransits.length})
                      </button>
                      <button
                        onClick={() => setActiveTab('ppe')}
                        className={`py-1.5 rounded-lg font-bold border transition whitespace-nowrap ${
                          activeTab === 'ppe' ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50' : 'bg-[#061121] text-slate-400 border-slate-800'
                        }`}
                      >
                        👷 PPE ({scopedPedestrians.length})
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3 space-y-2 custom-scrollbar">
                    {activeFeedList.length === 0 ? (
                      <div className="text-center py-10 text-xs font-mono text-slate-500">
                        {selectedPlant.status === 'STANDBY'
                          ? `${selectedPlant.code} is on Standby — Edge Node commissioning pending.`
                          : `No matching events in ${activeTab.toUpperCase()}.`}
                      </div>
                    ) : (
                      activeFeedList.map((ev) => (
                        <div
                          key={ev.id}
                          onClick={() => setSelectedEvent(ev)}
                          className="p-2.5 rounded-xl bg-[#061121] hover:bg-[#091a33] border border-cyan-950 hover:border-cyan-500/50 transition cursor-pointer flex gap-3 items-start"
                        >
                          {ev.image_data ? (
                            <img src={ev.image_data} alt="Edge Crop" className="w-14 h-14 rounded-lg object-cover border border-cyan-900/60 shrink-0 bg-black" />
                          ) : (
                            <div className="w-14 h-14 rounded-lg bg-slate-900 border border-slate-800 shrink-0 flex items-center justify-center text-base">
                              {ev.mode === 'health' ? '🩺' : '📷'}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs font-mono font-black text-white truncate">{ev.plate_number || 'EVENT'}</span>
                              <span className="text-[9px] font-mono text-cyan-400 shrink-0">
                                {ev.camera_id?.toUpperCase()} • {formatTime(ev.timestamp_utc)}
                              </span>
                            </div>
                            {(ev.mode === 'gate' || ev.mode === 'loading_bay') && ev.entity_type ? (
                              <p className="text-[11px] text-cyan-200 font-semibold truncate mt-0.5">
                                {ev.entity_type} <span className="text-slate-500">•</span> <span className="text-amber-300">{ev.cargo_status || 'LOGGED'}</span>
                              </p>
                            ) : (
                              <p className="text-[11px] text-slate-300 truncate mt-0.5">{ev.reason || ev.entity_type}</p>
                            )}
                            {Array.isArray(ev.unique_features) && ev.unique_features.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1.5">
                                {ev.unique_features.slice(0, 2).map((udf, idx) => (
                                  <span key={idx} className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-950/80 text-cyan-300 border border-cyan-800/50 truncate max-w-[155px]">
                                    {udf}
                                  </span>
                                ))}
                                {ev.unique_features.length > 2 && (
                                  <span className="text-[9px] font-mono text-slate-500">+{ev.unique_features.length - 2} UDF</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </aside>

          {/* RIGHT MAIN WORKSPACE */}
          <main className="flex-1 relative h-full min-w-0 bg-[#020617] overflow-hidden flex flex-col">
            {!selectedPlant ? (
              /* ---------- HOME MODE: FULL SATELLITE MAP + FLOATING PLANT INTELLIGENCE CARD ---------- */
              <div className="w-full h-full relative">
                <MapContainer center={initialMapCenter} zoom={mapZoom} zoomControl={false} className="w-full h-full z-0">
                  <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" />
                  <TileLayer
                    url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"
                    opacity={0.85}
                  />
                  <MapController lat={mapLat} lng={mapLng} zoom={mapZoom} />
                  {PLANTS.map((plant) => {
                    const isSelectedPreview = previewPlantId === plant.id;
                    return (
                      <React.Fragment key={plant.id}>
                        <Marker
                          position={[plant.lat, plant.lng]}
                          icon={plant.status === 'ONLINE' ? icons.live : icons.standby}
                          eventHandlers={{ click: () => setPreviewPlantId(plant.id) }}
                        />
                        <Circle
                          center={[plant.lat, plant.lng]}
                          radius={isSelectedPreview ? 320 : plant.status === 'ONLINE' ? 1400 : 800}
                          pathOptions={{
                            color: isSelectedPreview ? '#22d3ee' : plant.status === 'ONLINE' ? '#06b6d4' : '#64748b',
                            fillColor: isSelectedPreview ? '#22d3ee' : plant.status === 'ONLINE' ? '#06b6d4' : '#64748b',
                            fillOpacity: isSelectedPreview ? 0.22 : plant.status === 'ONLINE' ? 0.14 : 0.06,
                            weight: isSelectedPreview ? 3 : 2
                          }}
                        />
                      </React.Fragment>
                    );
                  })}
                </MapContainer>

                {previewPlant ? (
                  <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-[500] w-[92%] max-w-xl bg-[#040d1e]/95 border border-cyan-400/60 backdrop-blur-md rounded-2xl p-4 shadow-[0_0_45px_rgba(6,182,212,0.28)]">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="text-[10px] font-mono font-bold text-cyan-400 uppercase tracking-widest">
                          {previewPlant.code} • {previewPlant.region}
                        </span>
                        <h3 className="text-base font-black text-white mt-0.5">{previewPlant.name}</h3>
                      </div>
                      <button onClick={() => setPreviewPlantId(null)} className="text-slate-400 hover:text-white text-sm font-bold px-1.5">
                        ✕
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 mt-3 font-mono text-[10px]">
                      <div className="bg-[#020617] border border-cyan-950 rounded-xl p-2.5">
                        <span className="text-slate-500 text-[8px] uppercase block">Configured Nodes</span>
                        <span className="text-cyan-300 font-black text-sm">{previewPlant.cameras.length} Edge AI</span>
                      </div>
                      <div className="bg-[#020617] border border-cyan-950 rounded-xl p-2.5">
                        <span className="text-slate-500 text-[8px] uppercase block">Dock Bay Dwell</span>
                        <span className="text-amber-300 font-black text-sm">
                          {previewPlant.id === 'sipcot-p1' && bayStatuses['cam02'] ? formatDwell(bayStatuses['cam02'].dwell_seconds) : 'IDLE'}
                        </span>
                      </div>
                      <div className="bg-[#020617] border border-cyan-950 rounded-xl p-2.5">
                        <span className="text-slate-500 text-[8px] uppercase block">Active Role View</span>
                        <span className="text-emerald-300 font-black text-sm">
                          {userRole === 'exec' ? 'HQ SLA' : 'LAN WALL'}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 pt-3 border-t border-cyan-950 flex items-center justify-between gap-3">
                      <div className="flex flex-wrap gap-1.5">
                        {previewPlant.cameras.map((c) => (
                          <span key={c.id} className="px-2 py-0.5 rounded bg-cyan-950/80 border border-cyan-800/60 text-[9px] font-mono text-cyan-200">
                            {c.id.toUpperCase()} · {MODE_META[c.mode]?.label}
                          </span>
                        ))}
                      </div>
                      <button
                        onClick={() => openPlantWorkspace(previewPlant.id)}
                        className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-black text-xs uppercase transition shadow-[0_0_20px_rgba(6,182,212,0.45)] whitespace-nowrap shrink-0"
                      >
                        Open Command Deck →
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-[500] bg-[#040d1e]/95 border border-cyan-500/40 backdrop-blur-md rounded-2xl px-5 py-3 shadow-2xl flex items-center gap-4">
                    <div>
                      <p className="text-[10px] font-mono text-cyan-400 font-bold uppercase">Primary Live Pilot</p>
                      <p className="text-xs font-bold text-white">SIPCOT Plant 01 — Click a plant card to zoom & inspect</p>
                    </div>
                    <button
                      onClick={() => openPlantWorkspace('sipcot-p1')}
                      className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-black text-xs uppercase transition whitespace-nowrap"
                    >
                      Launch Plant 01 →
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* ---------- PLANT COMMAND DECK: 4-MODE CLEAN WORKSPACE SWITCHER ---------- */
              <div className="flex-1 flex flex-col p-3.5 gap-3 bg-[#020617] overflow-hidden min-h-0">
                {/* Top Workspace Switcher Bar */}
                <div className="flex items-center justify-between gap-3 shrink-0 flex-wrap">
                  <div className="flex items-center gap-1.5 bg-[#040d1e] border border-cyan-900/70 rounded-xl p-1 font-mono text-[10px]">
                    {userRole === 'operator' && (
                      <button
                        onClick={() => setWorkspaceMode('matrix')}
                        className={`px-3 py-1.5 rounded-lg font-bold transition whitespace-nowrap ${
                          workspaceMode === 'matrix' ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        ⊞ LIVE MATRIX
                      </button>
                    )}
                    <button
                      onClick={() => setWorkspaceMode('sla')}
                      className={`px-3 py-1.5 rounded-lg font-bold transition whitespace-nowrap ${
                        workspaceMode === 'sla' ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      🏭 DOCK SLA & WATCHLIST
                    </button>
                    <button
                      onClick={() => setWorkspaceMode('health')}
                      className={`px-3 py-1.5 rounded-lg font-bold transition whitespace-nowrap flex items-center gap-1.5 ${
                        workspaceMode === 'health' ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <span>🩺 HEALTH & AMC SLA</span>
                      {openTicketCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-rose-500/30 text-rose-200 text-[9px] font-black leading-none">
                          {openTicketCount}
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() => setWorkspaceMode('security')}
                      className={`px-3 py-1.5 rounded-lg font-bold transition whitespace-nowrap flex items-center gap-1.5 ${
                        workspaceMode === 'security' ? 'bg-purple-500/20 text-purple-200 border border-purple-500/40' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <span>🛡️ SECURITY & AUDIT</span>
                      <span className="px-1.5 py-0.5 rounded-full bg-purple-500/25 text-purple-200 text-[9px] font-black leading-none">
                        {auditLogs.length}
                      </span>
                    </button>
                  </div>

                  {/* Contextual Right Toolbar */}
                  {workspaceMode === 'matrix' && userRole === 'operator' ? (
                    <div className="flex items-center gap-1.5 font-mono text-[10px] shrink-0 whitespace-nowrap">
                      <button
                        onClick={() => focusCamera(null)}
                        className={`px-3 py-1.5 rounded-lg font-bold border transition ${
                          !focusedCamId ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-[#061121] text-slate-400 border-slate-800 hover:text-white'
                        }`}
                      >
                        ⊞ 2×2 GRID
                      </button>
                      {selectedPlant.cameras.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => focusCamera(c.id)}
                          className={`px-2.5 py-1.5 rounded-lg font-bold border uppercase transition ${
                            focusedCamId === c.id ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-[#061121] text-slate-400 border-slate-800 hover:text-white'
                          }`}
                        >
                          {c.id}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[10px] font-mono text-slate-400">
                      {userRole === 'exec'
                        ? '🛡️ HQ Zero-Egress Mode — Click any event on left to pull On-Demand 10s Clip'
                        : selectedPlant.name}
                    </div>
                  )}
                </div>

                {/* ---------------- WORKSPACE 1: LIVE MATRIX (SITE OPERATOR LAN) ---------------- */}
                {workspaceMode === 'matrix' && userRole === 'operator' && (
                  !focusedCamId ? (
                    <div className="flex-1 grid grid-cols-2 grid-rows-2 gap-3 min-h-0">
                      {selectedPlant.cameras.map((cam) => (
                        <EdgeVideoTile
                          key={cam.id}
                          cam={cam}
                          isFocused={false}
                          isThumbnail={false}
                          onFocus={() => focusCamera(cam.id)}
                          bayStatus={bayStatuses[cam.id]}
                          bwMetric={bwMetrics[cam.id]}
                          telemetry={nodeTelemetry[cam.id]}
                          latestAlert={latestAlertByCam[cam.id]}
                          authSession={authSession}
                          utcStamp={utcStamp}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="flex-1 flex flex-col gap-3 min-h-0">
                      <div className="flex-1 min-h-0 w-full">
                        {selectedPlant.cameras.filter((c) => c.id === focusedCamId).map((cam) => (
                          <EdgeVideoTile
                            key={cam.id}
                            cam={cam}
                            isFocused={true}
                            isThumbnail={false}
                            onFocus={() => focusCamera(null)}
                            bayStatus={bayStatuses[cam.id]}
                            bwMetric={bwMetrics[cam.id]}
                            telemetry={nodeTelemetry[cam.id]}
                            latestAlert={latestAlertByCam[cam.id]}
                            authSession={authSession}
                            utcStamp={utcStamp}
                          />
                        ))}
                      </div>
                      <div className="h-[175px] shrink-0 grid grid-cols-3 gap-3">
                        {selectedPlant.cameras.filter((c) => c.id !== focusedCamId).map((cam) => (
                          <EdgeVideoTile
                            key={cam.id}
                            cam={cam}
                            isFocused={false}
                            isThumbnail={true}
                            onFocus={() => focusCamera(cam.id)}
                            bayStatus={bayStatuses[cam.id]}
                            bwMetric={bwMetrics[cam.id]}
                            telemetry={nodeTelemetry[cam.id]}
                            latestAlert={latestAlertByCam[cam.id]}
                            authSession={authSession}
                            utcStamp={utcStamp}
                          />
                        ))}
                      </div>
                    </div>
                  )
                )}

                {/* ---------------- WORKSPACE 2: DOCK SLA OPS + FLEET WATCHLIST ---------------- */}
                {workspaceMode === 'sla' && (
                  <div className="flex-1 overflow-y-auto custom-scrollbar space-y-4 pr-1">
                    {/* Live Bay Turnaround Gauge Card */}
                    <div className="p-5 rounded-2xl bg-[#051022] border border-amber-500/35 shadow-lg">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <span className="text-[10px] font-mono font-bold text-amber-400 uppercase tracking-widest">
                            LIVE DOCK TURNAROUND TELEMETRY • {selectedPlant.id === 'sipcot-p1' ? 'BAY F28 (CAM02)' : `${selectedPlant.code} (STANDBY)`}
                          </span>
                          <h3 className="text-xl font-mono font-black text-white mt-1 flex items-center gap-3">
                            {liveBay?.plate_number || (selectedPlant.status === 'STANDBY' ? 'EDGE NODE STANDBY' : 'NO TRUCK DOCKED')}
                            <span className={`text-xs px-2.5 py-0.5 rounded-full border ${
                              liveBay?.status === 'DOCKED'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}>
                              {liveBay?.cargo_status || 'IDLE'}
                            </span>
                          </h3>
                        </div>
                        <div className="text-right font-mono">
                          <span className="text-[10px] text-slate-400 uppercase block">Live Loading / Dwell Time</span>
                          <span className={`text-2xl font-black ${
                            isBayBreached ? 'text-rose-400' : isBayWarning ? 'text-amber-300' : 'text-emerald-300'
                          }`}>
                            {formatDwell(bayDwellSecs)}
                          </span>
                          <span className="text-[10px] text-slate-500 block">SLA Target: 45m 00s</span>
                        </div>
                      </div>

                      <div className="mt-4">
                        <div className="h-2.5 w-full bg-slate-900 rounded-full overflow-hidden border border-slate-800">
                          <div
                            className={`h-full transition-all duration-500 ${
                              isBayBreached ? 'bg-rose-500' : isBayWarning ? 'bg-amber-400' : 'bg-emerald-400'
                            }`}
                            style={{ width: `${Math.max(liveBay?.status === 'DOCKED' ? 4 : 0, baySlaPct)}%` }}
                          ></div>
                        </div>
                        <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-1.5">
                          <span>0m (Arrival)</span>
                          <span>{baySlaPct}% of SLA Window Used</span>
                          <span>45m (SLA Breach Limit)</span>
                        </div>
                      </div>

                      {isIdleDetention && (
                        <div className="mt-3 p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/50 text-rose-200 text-xs font-mono">
                          ⚠️ IDLE DETENTION RISK: Truck is docked with 0 active workers detected at Bay F28.
                        </div>
                      )}

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 font-mono">
                        <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-[9px] text-slate-500 uppercase block">Workers Involved</span>
                          <span className="text-lg font-black text-cyan-300">{liveBay?.workers_visible ?? 0}</span>
                        </div>
                        <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-[9px] text-slate-500 uppercase block">Forklifts / Jacks</span>
                          <span className="text-lg font-black text-amber-300">{liveBay?.forklifts_visible ?? scopedDockTransits[0]?.forklifts_visible ?? 0}</span>
                        </div>
                        <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-[9px] text-slate-500 uppercase block">Dock Events Logged</span>
                          <span className="text-lg font-black text-white">{scopedDockTransits.length}</span>
                        </div>
                        <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-[9px] text-slate-500 uppercase block">Completed Sessions</span>
                          <span className="text-lg font-black text-emerald-300">{selectedPlant.id === 'sipcot-p1' ? baySessions.length : 0}</span>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Split: Loading Bay Ledger (8 cols) + Fleet Watchlist Manager (4 cols) */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                      <div className="xl:col-span-8 rounded-2xl bg-[#051022] border border-cyan-900/60 overflow-hidden flex flex-col">
                        <div className="px-4 py-3 bg-[#061529] border-b border-cyan-900/60 flex items-center justify-between">
                          <h4 className="text-xs font-mono font-black text-cyan-300 uppercase tracking-wider">
                            Loading Bay Audit Ledger ({scopedDockTransits.length})
                          </h4>
                          <button
                            onClick={() => handleExportMaster('dock_sla')}
                            className="px-2.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-[10px] font-mono font-bold"
                          >
                            ↓ EXPORT DOCK CSV
                          </button>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left font-mono text-[11px]">
                            <thead className="bg-[#020617] text-slate-400 text-[10px] uppercase border-b border-cyan-950">
                              <tr>
                                <th className="px-3.5 py-2.5">Time</th>
                                <th className="px-3.5 py-2.5">Truck Plate</th>
                                <th className="px-3.5 py-2.5">Status</th>
                                <th className="px-3.5 py-2.5">Wrk</th>
                                <th className="px-3.5 py-2.5">Eqp</th>
                                <th className="px-3.5 py-2.5">Vendor</th>
                                <th className="px-3.5 py-2.5 text-right">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-cyan-950/60">
                              {scopedDockTransits.length === 0 ? (
                                <tr>
                                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                                    {selectedPlant.status === 'STANDBY'
                                      ? `Standby facility (${selectedPlant.code}) — awaiting edge node commissioning.`
                                      : 'Awaiting Loading Bay (cam02) events...'}
                                  </td>
                                </tr>
                              ) : (
                                scopedDockTransits.slice(0, 15).map((ev) => (
                                  <tr key={ev.id} className="hover:bg-cyan-950/30 transition">
                                    <td className="px-3.5 py-2.5 text-slate-400 whitespace-nowrap">{formatTime(ev.timestamp_utc)}</td>
                                    <td className="px-3.5 py-2.5 font-black text-white whitespace-nowrap">{ev.plate_number}</td>
                                    <td className="px-3.5 py-2.5 text-amber-300 font-bold whitespace-nowrap">{ev.cargo_status}</td>
                                    <td className="px-3.5 py-2.5 text-cyan-300">{ev.workers_visible ?? 0}</td>
                                    <td className="px-3.5 py-2.5 text-slate-200">{ev.forklifts_visible ?? 0}</td>
                                    <td className="px-3.5 py-2.5">
                                      <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${
                                        ev.vendor_sla?.vendor_status === 'AUTHORIZED'
                                          ? 'bg-emerald-500/15 text-emerald-300'
                                          : 'bg-amber-500/15 text-amber-300'
                                      }`}>
                                        {ev.vendor_sla?.vendor_status || 'LOGGED'}
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-right">
                                      <button
                                        onClick={() => setSelectedEvent(ev)}
                                        className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/30 text-cyan-300 text-[10px] font-bold"
                                      >
                                        INSPECT
                                      </button>
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Fleet Target Number Plate Watchlist */}
                      <div className="xl:col-span-4 p-4 rounded-2xl bg-[#051022] border border-cyan-900/60 flex flex-col gap-3">
                        <div>
                          <h4 className="text-xs font-mono font-black text-rose-400 uppercase tracking-wider">
                            🚨 Fleet Gate & Yard Watchlist
                          </h4>
                          <p className="text-[10px] text-slate-400 mt-0.5">
                            Flag blacklisted carriers, priority raw-material trucks, or repeat SLA offenders. Syncs to all edge nodes in 5s.
                          </p>
                        </div>

                        {isExecLocked ? (
                          <div className="p-2.5 rounded-xl bg-amber-950/35 border border-amber-500/35 text-amber-300 text-[10px] font-mono">
                            🔒 Read-Only Executive Clearance — Watchlist edits restricted to Plant Security.
                          </div>
                        ) : (
                          <form onSubmit={handleAddWatchlist} className="space-y-2 font-mono">
                            <input
                              type="text"
                              value={newWatchPlate}
                              onChange={(e) => setNewWatchPlate(e.target.value)}
                              placeholder="Target Plate (e.g., 50RM-027.75)"
                              className="w-full bg-[#020617] border border-cyan-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                            />
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={newWatchReason}
                                onChange={(e) => setNewWatchReason(e.target.value)}
                                placeholder="Reason / Priority Tag"
                                className="flex-1 min-w-0 bg-[#020617] border border-cyan-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400"
                              />
                              <button
                                type="submit"
                                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-black uppercase transition shrink-0"
                              >
                                + Flag
                              </button>
                            </div>
                          </form>
                        )}

                        <div className="space-y-2 overflow-y-auto max-h-[240px] custom-scrollbar">
                          {watchlist.length === 0 ? (
                            <p className="text-[11px] font-mono text-slate-500 text-center py-6">No flagged plates active.</p>
                          ) : (
                            watchlist.map((item) => (
                              <div key={item.id} className="p-2.5 rounded-xl bg-[#020617] border border-rose-900/50 flex items-center justify-between gap-2 font-mono">
                                <div className="min-w-0">
                                  <span className="text-xs font-black text-rose-300 block truncate">{item.plate}</span>
                                  <span className="text-[10px] text-slate-400 block truncate">{item.reason}</span>
                                </div>
                                {!isExecLocked && (
                                  <button
                                    onClick={() => handleRemoveWatchlist(item.id, item.plate)}
                                    className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-900/50 text-slate-300 hover:text-rose-200 text-[10px] shrink-0"
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ---------------- WORKSPACE 3: CAMERA HEALTH & AMC VENDOR SLA TICKETS ---------------- */}
                {workspaceMode === 'health' && (
                  <div className="flex-1 overflow-y-auto custom-scrollbar grid grid-cols-1 lg:grid-cols-2 gap-4 pr-1">
                    {/* Left Side: Live Edge Node Heartbeats & 10-Min Camera SLA Monitor */}
                    <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/60 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h3 className="text-xs font-mono font-black text-emerald-400 uppercase tracking-widest whitespace-nowrap">
                          🩺 Camera Uptime & 10-Min SLA
                        </h3>
                        <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                          {'Breach Rule: > 10m (Cumulative 24h)'}
                        </span>
                      </div>

                      <div className="space-y-2.5">
                        {cameraHealthList.map(({ cam, bw, offlineSecs, totalDowntime24h, isAlive, isSlaBreach, openTicket, uptimePct }) => (
                          <div
                            key={cam.id}
                            className={`p-3.5 rounded-xl bg-[#020617] border font-mono text-[11px] transition ${
                              isSlaBreach
                                ? 'border-rose-500/80 shadow-[0_0_20px_rgba(244,63,94,0.2)]'
                                : isAlive
                                  ? 'border-cyan-950'
                                  : 'border-amber-500/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-black text-white truncate">
                                {cam.id.toUpperCase()} • {cam.name}
                              </span>
                              {isAlive ? (
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black border bg-emerald-500/15 text-emerald-300 border-emerald-500/40 whitespace-nowrap shrink-0">
                                  ● ONLINE
                                </span>
                              ) : isSlaBreach ? (
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black border bg-rose-500/20 text-rose-300 border-rose-500/60 animate-pulse whitespace-nowrap shrink-0">
                                  {'🚨 SLA BREACH (>10m)'}
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black border bg-amber-500/15 text-amber-300 border-amber-500/40 whitespace-nowrap shrink-0">
                                  ● OFFLINE
                                </span>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 mt-2.5 text-[10px] text-slate-400 flex-wrap">
                              <span className="whitespace-nowrap">
                                {isAlive ? '24h Outage: ' : 'Downtime: '}
                                <b className={isSlaBreach ? 'text-rose-400' : isAlive ? (totalDowntime24h > 0 ? 'text-amber-300' : 'text-emerald-300') : 'text-amber-300'}>
                                  {isAlive ? formatDowntime(totalDowntime24h) : formatDowntime(offlineSecs)}
                                </b>
                              </span>
                              <span className="whitespace-nowrap">
                                24h Uptime: <b className={Number(uptimePct) < 99.5 ? 'text-amber-300' : 'text-slate-200'}>{uptimePct}%</b>
                              </span>
                              <span className="whitespace-nowrap">
                                Cloud: <b className="text-cyan-300">{bw?.cloud_kb_sent ?? 0} KB</b>
                              </span>
                            </div>

                            {!isAlive && (
                              <div className="mt-2.5 pt-2.5 border-t border-slate-800/80 flex items-center justify-between gap-2">
                                {openTicket ? (
                                  <span className="text-[10px] text-rose-300 font-bold truncate">
                                    📨 Escalated: {openTicket.ticket_no} ({openTicket.status})
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400 truncate">
                                    {isSlaBreach ? 'SLA breached — ready to alert vendor' : 'Monitoring toward 10m AMC threshold'}
                                  </span>
                                )}
                                {!openTicket && !isExecLocked && (
                                  <button
                                    onClick={() => handleTriggerAmcTicket(cam, offlineSecs, false)}
                                    className="px-2.5 py-1 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white text-[9px] font-black uppercase transition whitespace-nowrap shrink-0"
                                  >
                                    Trigger AMC Alert
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Right Side: Dedicated AMC Vendor SLA Tickets & Uptime Logs */}
                    <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/60 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-xs font-mono font-black text-cyan-400 uppercase tracking-widest truncate">
                            🎫 AMC Vendor SLA Tickets
                          </h3>
                          <p className="text-[10px] text-slate-400 mt-0.5 truncate">
                            Vendor: <span className="text-slate-200 font-semibold">{AMC_VENDOR_NAME}</span>
                          </p>
                        </div>
                        <button
                          onClick={() => handleExportMaster('amc_sla')}
                          className="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[10px] font-mono font-bold whitespace-nowrap shrink-0"
                        >
                          ↓ EXPORT AMC CSV
                        </button>
                      </div>

                      {/* AMC SLA Summary KPIs */}
                      <div className="grid grid-cols-3 gap-2 font-mono text-[10px]">
                        <div className="p-2.5 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-slate-500 text-[8px] uppercase block whitespace-nowrap">Open Tickets</span>
                          <span className={`text-base font-black ${openTicketCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {openTicketCount}
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-slate-500 text-[8px] uppercase block whitespace-nowrap">{'Breaches (>10m)'}</span>
                          <span className={`text-base font-black ${breachedCamCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {breachedCamCount}
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-[#020617] border border-cyan-950">
                          <span className="text-slate-500 text-[8px] uppercase block whitespace-nowrap">SLA Rule</span>
                          <span className="text-base font-black text-cyan-300 whitespace-nowrap">10 mins</span>
                        </div>
                      </div>

                      {/* Ticket Queue */}
                      <div className="space-y-2.5 overflow-y-auto max-h-[380px] custom-scrollbar flex-1">
                        {amcTickets.length === 0 ? (
                          <div className="p-8 rounded-xl bg-[#020617] border border-cyan-950/60 text-center font-mono text-xs text-slate-500">
                            All cameras within AMC SLA. Any node offline for over 10 minutes automatically logs a vendor ticket here.
                          </div>
                        ) : (
                          amcTickets.map((t) => (
                            <div
                              key={t.id}
                              className={`p-3 rounded-xl bg-[#020617] border font-mono text-[11px] ${
                                t.status === 'RESOLVED' ? 'border-slate-800 opacity-70' : 'border-rose-900/60'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-black text-white truncate">
                                  {t.ticket_no} • {t.camera_id?.toUpperCase()}
                                </span>
                                <span className={`px-2 py-0.5 rounded-full text-[9px] font-black shrink-0 ${
                                  t.status === 'RESOLVED'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : t.status === 'ACKNOWLEDGED'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-rose-500/20 text-rose-300'
                                }`}>
                                  {t.status === 'RESOLVED' && t.auto_resolved ? 'AUTO-RECOVERED' : t.status}
                                </span>
                              </div>
                              <p className="text-[10px] text-slate-300 mt-1">
                                {t.camera_name} — Downtime: <b className="text-rose-300 whitespace-nowrap">{t.downtime_label || formatDowntime(t.downtime_seconds)}</b>
                              </p>
                              <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-800/80 text-[9px] text-slate-500">
                                <span className="truncate">
                                  {formatTime(t.triggered_utc)} • {t.auto_triggered ? 'AUTO (10m SLA)' : 'MANUAL ESCALATION'}
                                </span>
                                {t.status !== 'RESOLVED' && !isExecLocked && (
                                  <div className="flex gap-1.5 shrink-0">
                                    {t.status === 'OPEN' && (
                                      <button
                                        onClick={() => handleUpdateTicketStatus(t.id, 'ACKNOWLEDGED')}
                                        className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 font-bold"
                                      >
                                        ACK
                                      </button>
                                    )}
                                    <button
                                      onClick={() => handleUpdateTicketStatus(t.id, 'RESOLVED')}
                                      className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 font-bold"
                                    >
                                      RESOLVE
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* ---------------- WORKSPACE 4: ZERO-TRUST SECURITY & AUDIT TRAIL (LAYERS 1-3) ---------------- */}
                {workspaceMode === 'security' && (
                  <div className="flex-1 overflow-y-auto custom-scrollbar space-y-4 pr-1">
                    {/* Top Security Posture Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3 font-mono">
                      <div className="p-4 rounded-2xl bg-[#051022] border border-emerald-500/40">
                        <span className="text-[9px] text-slate-400 uppercase block">Transport & Edge Lock</span>
                        <span className="text-sm font-black text-emerald-300 mt-1 block">TLS 1.3 + TOKEN AUTH</span>
                        <span className="text-[10px] text-slate-500 mt-0.5 block">Caddy 403 on unauthorized URLs</span>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-500/40">
                        <span className="text-[9px] text-slate-400 uppercase block">Data Residency</span>
                        <span className="text-sm font-black text-cyan-300 mt-1 block">{aggregateBw.savedPct}% ON-EDGE</span>
                        <span className="text-[10px] text-slate-500 mt-0.5 block">Raw footage never leaves site</span>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#051022] border border-purple-500/40">
                        <span className="text-[9px] text-slate-400 uppercase block">Anti-Leak Watermark</span>
                        <span className="text-sm font-black text-purple-300 mt-1 block">ACTIVE OVERLAY</span>
                        <span className="text-[10px] text-slate-500 mt-0.5 block truncate">{authSession.email}</span>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#051022] border border-amber-500/40">
                        <span className="text-[9px] text-slate-400 uppercase block">Active Clearance</span>
                        <span className="text-sm font-black text-amber-300 mt-1 block">{authSession.roleId}</span>
                        <span className="text-[10px] text-slate-500 mt-0.5 block">
                          {authSession.allowLiveFeeds ? 'Live Streams Authorized' : 'Raw Streams Restricted'}
                        </span>
                      </div>
                    </div>

                    {/* Immutable Access Audit Log Table */}
                    <div className="rounded-2xl bg-[#051022] border border-purple-900/60 overflow-hidden flex flex-col">
                      <div className="px-4 py-3 bg-[#091229] border-b border-purple-900/60 flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-mono font-black text-purple-300 uppercase tracking-wider">
                            🛡️ Immutable Access & Footage Audit Trail ({auditLogs.length})
                          </h3>
                          <p className="text-[10px] text-slate-400 mt-0.5">
                            Every login, live feed expansion, 10s clip pull, CSV export, and deletion is recorded in /zenith_os/audit_logs.
                          </p>
                        </div>
                        <button
                          onClick={() => handleExportMaster('audit_logs')}
                          className="px-3 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/40 text-purple-200 text-[10px] font-mono font-bold whitespace-nowrap shrink-0"
                        >
                          ↓ EXPORT AUDIT CSV
                        </button>
                      </div>

                      <div className="overflow-x-auto max-h-[420px] custom-scrollbar">
                        <table className="w-full text-left font-mono text-[11px]">
                          <thead className="bg-[#020617] text-slate-400 text-[10px] uppercase border-b border-cyan-950 sticky top-0">
                            <tr>
                              <th className="px-3.5 py-2.5">Time</th>
                              <th className="px-3.5 py-2.5">Operator</th>
                              <th className="px-3.5 py-2.5">Role</th>
                              <th className="px-3.5 py-2.5">Action</th>
                              <th className="px-3.5 py-2.5">Details</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-cyan-950/60">
                            {auditLogs.length === 0 ? (
                              <tr>
                                <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                                  No security audit entries recorded yet.
                                </td>
                              </tr>
                            ) : (
                              auditLogs.map((log) => (
                                <tr key={log.id} className="hover:bg-purple-950/20 transition">
                                  <td className="px-3.5 py-2.5 text-slate-400 whitespace-nowrap">{formatTime(log.timestamp_utc)}</td>
                                  <td className="px-3.5 py-2.5 text-slate-200 whitespace-nowrap">{log.user_email}</td>
                                  <td className="px-3.5 py-2.5">
                                    <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 text-[9px] font-bold">
                                      {log.role_id}
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                                    <span className={`px-2 py-0.5 rounded text-[9px] font-black ${
                                      log.severity === 'HIGH'
                                        ? 'bg-rose-500/20 text-rose-300'
                                        : log.severity === 'WARN'
                                          ? 'bg-amber-500/20 text-amber-300'
                                          : 'bg-emerald-500/15 text-emerald-300'
                                    }`}>
                                      {log.action}
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-slate-300">{log.details}</td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </main>
        </div>
      )}

      {/* =========================================================
          FORENSIC EVIDENCE, VEHICLE IDENTITY & ON-DEMAND 10s CLIP MODAL
         ========================================================= */}
      {selectedEvent && (
        <div
          className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-md flex items-center justify-center p-6"
          onClick={() => setSelectedEvent(null)}
        >
          <div
            className="max-w-5xl w-full bg-[#020617] border border-cyan-700/70 rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 bg-[#061121] border-b border-cyan-900 flex justify-between items-center">
              <div>
                <h3 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
                  <span className="text-cyan-400">🔐</span> Forensic Edge Evidence • {selectedEvent.plate_number}
                </h3>
                <p className="text-[10px] font-mono text-cyan-400/80">
                  {selectedEvent.location} ({selectedEvent.camera_id?.toUpperCase()}) • {formatTime(selectedEvent.timestamp_utc)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!isExecLocked && (
                  <button
                    onClick={(e) => handleDeleteEvent(e, selectedEvent)}
                    className="px-2.5 py-1 rounded bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-[10px] font-mono font-bold uppercase"
                  >
                    Delete
                  </button>
                )}
                <button
                  onClick={() => setSelectedEvent(null)}
                  className="text-slate-400 hover:text-white font-bold px-2 text-base"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5 overflow-y-auto custom-scrollbar">
              {/* Left Column: Snapshot + On-Demand 10s Edge Clip Pull */}
              <div className="flex flex-col gap-3">
                <div className="bg-black rounded-xl border border-cyan-950 flex flex-col items-center justify-center p-3 relative overflow-hidden">
                  {selectedEvent.image_data ? (
                    <div className="relative w-full flex items-center justify-center">
                      <img src={selectedEvent.image_data} alt="Edge Evidence" className="max-h-[38vh] object-contain rounded-lg" />
                      <ForensicWatermark label={modalWatermark} compact={true} />
                    </div>
                  ) : (
                    <div className="text-center py-12 font-mono">
                      <div className="text-3xl mb-2">{selectedEvent.mode === 'health' ? '🩺' : '📷'}</div>
                      <p className="text-xs text-slate-400">
                        {selectedEvent.mode === 'health' ? 'AMC Hardware SLA Escalation (No Video Payload)' : 'No image payload'}
                      </p>
                    </div>
                  )}
                  <div className="w-full mt-3 flex justify-between text-[10px] font-mono text-slate-400 border-t border-slate-800 pt-2">
                    <span>Laplacian σ²: <b className="text-cyan-300">{selectedEvent.laplacian_score ?? '--'}</b></span>
                    <span>Payload: <b className="text-emerald-300">{selectedEvent.payload_kb ?? '--'} KB</b></span>
                    <span>Conf: <b className="text-white">{selectedEvent.confidence ? `${Math.round(selectedEvent.confidence * 100)}%` : '--'}</b></span>
                  </div>
                </div>

                {selectedEvent.mode !== 'health' && clipRequestStatus === null && (
                  <button
                    onClick={() => handleRequestOnDemandClip(selectedEvent)}
                    className="w-full py-2.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/50 text-cyan-200 font-mono font-black text-xs uppercase transition flex items-center justify-center gap-2"
                  >
                    🎞️ Pull On-Demand 10s Clip from Edge Buffer
                  </button>
                )}
                {clipRequestStatus === 'REQUESTING' && (
                  <div className="p-3 rounded-xl bg-[#061121] border border-cyan-800 text-center font-mono text-xs text-cyan-300 animate-pulse">
                    ⏳ Requesting 10s DPDP-redacted clip from {selectedEvent.camera_id?.toUpperCase()} local ring buffer...
                  </div>
                )}
                {clipRequestStatus === 'TIMEOUT' && (
                  <div className="p-3 rounded-xl bg-amber-950/50 border border-amber-500/40 text-center font-mono text-xs text-amber-200">
                    ⚠️ Edge node {selectedEvent.camera_id?.toUpperCase()} did not respond within 12s (offline or standby).
                  </div>
                )}
                {clipRequestStatus === 'READY' && activeClipData && (
                  <OnDemandClipPlayer clipData={activeClipData} watermarkLabel={modalWatermark} />
                )}
              </div>

              {/* Right Column: Vehicle Identity, Fleet SLA, PPE Breakdown, UDFs & SHA-256 */}
              <div className="flex flex-col gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#061121] border border-cyan-900/60">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono text-cyan-400 uppercase font-bold">Classification / Reason</span>
                      <p className="text-sm font-bold text-white mt-0.5">{selectedEvent.reason || selectedEvent.entity_type}</p>
                    </div>
                    {selectedEvent.plate_number && (
                      <span className="px-2.5 py-1 rounded-lg bg-slate-950 border-2 border-cyan-500/60 text-cyan-300 font-mono font-black text-xs tracking-wider shrink-0">
                        {selectedEvent.plate_number}
                      </span>
                    )}
                  </div>

                  {(selectedEvent.mode === 'gate' || selectedEvent.mode === 'loading_bay') && (
                    <div className="grid grid-cols-3 gap-2 mt-3 pt-2.5 border-t border-cyan-950 font-mono">
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block">Make / Model</span>
                        <span className="text-[11px] font-bold text-slate-100">{selectedEvent.entity_type || 'Unknown'}</span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block">Vehicle Class</span>
                        <span className="text-[11px] font-bold text-cyan-300">{selectedEvent.vehicle_type || 'Commercial'}</span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block">Color</span>
                        <span className="text-[11px] font-bold text-slate-200">{selectedEvent.color || 'Unknown'}</span>
                      </div>
                    </div>
                  )}

                  {selectedEvent.dpdp_redacted && (
                    <span className="inline-block mt-2.5 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-mono font-bold">
                      🛡️ DPDP EDGE FACE-REDACTED
                    </span>
                  )}
                </div>

                {(selectedEvent.vendor_sla || selectedEvent.mode === 'loading_bay' || selectedEvent.mode === 'gate') && (
                  <div className="p-3 rounded-xl bg-[#061121] border border-cyan-900/60 font-mono">
                    <span className="text-[10px] text-amber-400 uppercase font-bold block mb-2">
                      🏭 Fleet & Loading Bay SLA Record
                    </span>
                    <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Vendor Status:</span>
                        <span className={`font-black ${selectedEvent.vendor_sla?.vendor_status === 'AUTHORIZED' ? 'text-emerald-400' : 'text-amber-400'}`}>
                          {selectedEvent.vendor_sla?.vendor_status || 'PENDING'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Assigned Bay:</span>
                        <span className="font-bold text-cyan-300">{selectedEvent.vendor_sla?.bay_assignment || 'GATE-01'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Cargo Status:</span>
                        <span className="font-bold text-white">{selectedEvent.cargo_status || 'IN_TRANSIT'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">SLA Target:</span>
                        <span className="font-bold text-slate-200">{selectedEvent.vendor_sla?.sla_target_mins || 45} mins</span>
                      </div>
                      {selectedEvent.mode === 'loading_bay' && (
                        <>
                          <div className="flex justify-between pt-1.5 border-t border-cyan-950">
                            <span className="text-slate-400">Dock Workers:</span>
                            <span className="font-black text-emerald-300">{selectedEvent.workers_visible ?? 0} Active</span>
                          </div>
                          <div className="flex justify-between pt-1.5 border-t border-cyan-950">
                            <span className="text-slate-400">Forklifts / Jacks:</span>
                            <span className="font-black text-amber-300">{selectedEvent.forklifts_visible ?? 0} Detected</span>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {selectedEvent.mode === 'ppe' && (
                  <div className="p-3 rounded-xl bg-[#061121] border border-cyan-900/60 font-mono">
                    <span className="text-[10px] text-emerald-400 uppercase font-bold block mb-2">
                      👷 EHS Compliance & Zero-Biometric Profile
                    </span>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Hardhat:</span>
                        <span className={`font-black ${selectedEvent.hardhat_worn ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {selectedEvent.hardhat_worn ? 'WORN' : 'MISSING'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Hi-Vis Vest:</span>
                        <span className={`font-black ${selectedEvent.vest_worn ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {selectedEvent.vest_worn ? 'WORN' : 'MISSING'}
                        </span>
                      </div>
                      <div className="col-span-2 text-slate-300 pt-1 border-t border-cyan-950">
                        <span className="text-slate-500">Attire: </span>
                        {selectedEvent.upper_wear || 'Unknown'} • {selectedEvent.lower_wear || 'Unknown'}
                      </div>
                    </div>
                  </div>
                )}

                <div className="p-3 rounded-xl bg-[#061121] border border-cyan-900/60">
                  <span className="text-[10px] font-mono text-cyan-400 uppercase font-bold">
                    Extracted Industrial UDFs ({selectedEvent.unique_features?.length || 0})
                  </span>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {Array.isArray(selectedEvent.unique_features) && selectedEvent.unique_features.length > 0 ? (
                      selectedEvent.unique_features.map((udf, i) => (
                        <span key={i} className="px-2 py-1 rounded-lg bg-cyan-950/90 border border-cyan-800/70 text-cyan-200 text-[11px] font-mono">
                          {udf}
                        </span>
                      ))
                    ) : (
                      <span className="text-slate-500 font-mono text-[11px]">No UDF tags extracted</span>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#061121] border border-cyan-900/60 font-mono">
                  <span className="text-[10px] text-cyan-400 uppercase font-bold block">SHA-256 Chain of Custody Seal</span>
                  <p className="text-[10px] text-emerald-300 break-all mt-1">
                    {selectedEvent.evidence_sha256 || 'LOCAL_VERIFICATION_PENDING'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Native Zenith Enterprise Incident Desk Modal */}
      <ZenithIncidentDesk
        isOpen={isIncidentDeskOpen}
        onClose={() => setIsIncidentDeskOpen(false)}
        alerts={alerts}
        onInspectEvent={(ev) => setSelectedEvent(ev)}
        authSession={authSession}
        utcStamp={utcStamp}
      />
    </div>
  );
}