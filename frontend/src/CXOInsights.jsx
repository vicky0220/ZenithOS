import React, { useMemo, useState } from 'react';

const SLA_TARGET_SECS = 45 * 60;
const SLA_TARGET_MINS = 45;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const formatDwell = (secs) => {
  if (!secs || secs < 0) return '00m 00s';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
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

const isWithinLast24h = (item, nowMs) => {
  const raw = item?.timestamp ?? item?.created_at ?? item?.createdAt ?? item?.time;
  if (raw == null) return true; // safe fallback if legacy record has no timestamp
  let ms = NaN;
  if (typeof raw === 'number') {
    ms = raw < 1e12 ? raw * 1000 : raw;
  } else if (typeof raw === 'string') {
    const asNum = Number(raw);
    ms = !Number.isNaN(asNum) && raw.trim() !== '' ? (asNum < 1e12 ? asNum * 1000 : asNum) : Date.parse(raw);
  }
  if (Number.isNaN(ms)) return true;
  return nowMs - ms <= TWENTY_FOUR_HOURS_MS;
};

export default function CXOInsights({
  plants = [],
  alerts = [],
  dockTransits = [],
  gateTransits = [],
  pedestrians = [],
  bayStatuses = {},
  baySessions = [],
  cameraHealthList = [],
  amcTickets = [],
  aggregateBw = { savedPct: '99.95', rawMb: '0.0', cloudKb: '0.0', droppedBlur: 0 },
  onOpenPlant,
  onExportMaster,
  onClose
}) {
  // Interactive What-If Simulator Controls (Client-Side Digital Twin Preview)
  const [simArrivals, setSimArrivals] = useState(4);
  const [simBays, setSimBays] = useState(2);
  const [simCrew, setSimCrew] = useState(3);

  // 1. Live Operational Rollups (SIPCOT Plant 01 Live Telemetry)
  const metrics = useMemo(() => {
    const nowMs = Date.now();
    const recentAlerts = alerts.filter((a) => isWithinLast24h(a, nowMs));

    // All-time categorized counts (for full vault distribution)
    const hazardAlertsAll = alerts.filter((a) => a.mode === 'hazard');
    const ppeAlertsAll = alerts.filter((a) => a.mode === 'ppe');
    const fleetAlertsAll = alerts.filter((a) => a.mode === 'gate' || a.mode === 'loading_bay');
    const amcAlertsAll = alerts.filter((a) => a.mode === 'health');

    // 24h rolling counts (for live Plant Health Score & Risk Index)
    const hazard24h = recentAlerts.filter((a) => a.mode === 'hazard');
    const ppe24h = recentAlerts.filter((a) => a.mode === 'ppe');
    const fleet24h = recentAlerts.filter((a) => a.mode === 'gate' || a.mode === 'loading_bay');
    const amc24h = recentAlerts.filter((a) => a.mode === 'health');

    const liveBay = bayStatuses?.['cam02'] || null;
    const liveDwell = liveBay?.dwell_seconds || 0;

    // Average Dock TAT across completed sessions + live bay
    const sessionDwells = baySessions
      .map((s) => Number(s.dwell_seconds || s.duration_seconds || 0))
      .filter((d) => d > 0);
    if (liveDwell > 0) sessionDwells.push(liveDwell);
    const avgDockTatSecs = sessionDwells.length
      ? Math.round(sessionDwells.reduce((a, b) => a + b, 0) / sessionDwells.length)
      : liveDwell;

    const hasDockActivity = avgDockTatSecs > 0;
    const tatUnderSlaPct = hasDockActivity
      ? Math.max(0, Math.round(((SLA_TARGET_SECS - avgDockTatSecs) / SLA_TARGET_SECS) * 100))
      : null;

    // True Cumulative 24h Sensor Uptime (average across SIPCOT cameras)
    const avgUptime = cameraHealthList.length
      ? cameraHealthList.reduce((sum, h) => sum + Number(h.uptimePct || 0), 0) / cameraHealthList.length
      : 99.98;
    const onlineCams = cameraHealthList.filter((h) => h.isAlive).length;
    const openAmcTickets = amcTickets.filter((t) => t.status !== 'RESOLVED').length;

    // Weighted 24h Plant Health Score (0 - 100)
    // Dock SLA (30) + EHS/PPE (30) + Hazard-Free (20) + Sensor Uptime (20)
    const dockScore = hasDockActivity && avgDockTatSecs > SLA_TARGET_SECS
      ? Math.max(10, 30 - Math.round(((avgDockTatSecs - SLA_TARGET_SECS) / 60) * 1.5))
      : 30;
    const ppeScore = Math.max(8, 30 - ppe24h.length * 4);
    const hazardScore = Math.max(0, 20 - hazard24h.length * 10);
    const uptimeScore = Math.round((avgUptime / 100) * 20);
    const healthScore = Math.min(100, Math.max(0, dockScore + ppeScore + hazardScore + uptimeScore));

    // 24h Operational Risk Level
    let riskLevel = 'LOW';
    let riskColor = 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15';
    if (hazard24h.length > 0 || (hasDockActivity && avgDockTatSecs > SLA_TARGET_SECS) || openAmcTickets > 0) {
      riskLevel = 'CRITICAL';
      riskColor = 'text-rose-300 border-rose-500/50 bg-rose-500/15';
    } else if (ppe24h.length > 0 || fleet24h.length > 0 || onlineCams === 0) {
      riskLevel = 'ELEVATED';
      riskColor = 'text-amber-300 border-amber-500/40 bg-amber-500/15';
    }

    // Estimated Detention Penalty Saved (₹2,500 saved per on-time turnaround cycle)
    const onTimeCycles = Math.max(dockTransits.length, baySessions.length, liveBay ? 1 : 0);
    const estDetentionSavedInr = onTimeCycles * 2500;

    return {
      recentCount: recentAlerts.length,
      hazard24hCount: hazard24h.length,
      ppe24hCount: ppe24h.length,
      amc24hCount: amc24h.length,
      hazardCount: hazardAlertsAll.length,
      ppeCount: ppeAlertsAll.length,
      fleetCount: fleetAlertsAll.length,
      amcCount: amcAlertsAll.length,
      dpdpAuditCount: Math.max(pedestrians.length, ppeAlertsAll.length),
      liveBay,
      hasDockActivity,
      avgDockTatSecs,
      tatUnderSlaPct,
      avgUptime: avgUptime.toFixed(2),
      onlineCams,
      totalCams: cameraHealthList.length,
      openAmcTickets,
      dockScore,
      ppeScore,
      hazardScore,
      uptimeScore,
      healthScore,
      riskLevel,
      riskColor,
      estDetentionSavedInr
    };
  }, [alerts, dockTransits, pedestrians, bayStatuses, baySessions, cameraHealthList, amcTickets]);

  // 2. Client-Side "What-If" Dock & Yard Digital Twin Simulation
  const simResult = useMemo(() => {
    // Anchor base service time to live plant telemetry when available; otherwise 30-min baseline
    const baseServiceMins = metrics.avgDockTatSecs >= 60 ? Math.min(60, Math.round(metrics.avgDockTatSecs / 60)) : 30;
    const crewPerBay = simCrew / Math.max(1, simBays);
    // Ideal crew ratio ~1.5 units/bay; under-staffing slows service, extra crew gives diminishing speedups
    const efficiency = Math.min(1.35, Math.max(0.55, 0.7 + crewPerBay * 0.25));
    const effectiveServiceMins = Math.round(baseServiceMins / efficiency);

    const capacityPerHr = simBays * (60 / Math.max(10, effectiveServiceMins));
    const utilization = simArrivals / Math.max(0.1, capacityPerHr);
    const utilizationPct = Math.round(utilization * 100);

    // Smooth deterministic queue wait model (M/M/c-inspired with saturated backlog ramp)
    const queueAt92 = (Math.pow(0.92, 2) / (1 - 0.92)) * (effectiveServiceMins / (simBays * 2.5));
    const queueWaitMins =
      utilization <= 0.92
        ? Math.round((Math.pow(utilization, 2) / Math.max(0.08, 1 - utilization)) * (effectiveServiceMins / (simBays * 2.5)))
        : Math.round(queueAt92 + (utilization - 0.92) * 55);

    const projectedTatMins = effectiveServiceMins + queueWaitMins;

    let risk = 'LOW';
    let riskBadge = 'text-emerald-300 bg-emerald-500/15 border-emerald-500/40';
    let recommendation = `Optimal dock flow — projected ${projectedTatMins}m turnaround stays well within the ${SLA_TARGET_MINS}m SLA with spare bay capacity.`;

    if (projectedTatMins > SLA_TARGET_MINS || utilization >= 1.0) {
      risk = 'CRITICAL';
      riskBadge = 'text-rose-300 bg-rose-500/15 border-rose-500/50';
      const staggerMins = Math.max(10, Math.round((projectedTatMins - SLA_TARGET_MINS) * 0.6));
      if (simBays < 4) {
        recommendation = `SLA breach projected (+${Math.max(1, projectedTatMins - SLA_TARGET_MINS)}m over target). Open 1 standby loading bay or stagger inbound gate slots by ${staggerMins} mins.`;
      } else if (crewPerBay < 1.5) {
        recommendation = `Crew bottleneck detected (${crewPerBay.toFixed(1)} units/bay). Reallocate +1 forklift/crew unit to active bays or cap gate entry at ${Math.max(1, Math.floor(capacityPerHr * 0.85))} trucks/hr.`;
      } else {
        recommendation = `Yard saturation (${utilizationPct}% load). Stagger incoming gate-entry windows to ${Math.max(1, Math.floor(capacityPerHr * 0.85))} trucks/hr to prevent corridor queue spillover.`;
      }
    } else if (projectedTatMins >= 36 || utilization >= 0.8) {
      risk = 'ELEVATED';
      riskBadge = 'text-amber-300 bg-amber-500/15 border-amber-500/40';
      recommendation = `Approaching ${SLA_TARGET_MINS}m SLA threshold (${utilizationPct}% utilization). Pre-stage forklift crew and hold non-priority arrivals at gate buffer.`;
    }

    return {
      baseServiceMins,
      effectiveServiceMins,
      queueWaitMins,
      projectedTatMins,
      utilizationPct,
      capacityPerHr: capacityPerHr.toFixed(1),
      risk,
      riskBadge,
      recommendation
    };
  }, [simArrivals, simBays, simCrew, metrics.avgDockTatSecs]);

  // 3. Auto-Generated Executive Shift Takeaways (No Excel Needed)
  const shiftTakeaways = useMemo(() => {
    const items = [];
    if (metrics.hasDockActivity) {
      const breached = metrics.avgDockTatSecs > SLA_TARGET_SECS;
      items.push({
        tag: breached ? 'DOCK BREACH' : 'DOCK SLA',
        tone: breached ? 'text-rose-300 bg-rose-500/15 border-rose-500/40' : 'text-emerald-300 bg-emerald-500/15 border-emerald-500/40',
        text: breached
          ? `Bay F28 turnaround (${formatDwell(metrics.avgDockTatSecs)}) exceeded the 45-min SLA target${metrics.liveBay?.plate_number ? ` for ${metrics.liveBay.plate_number}` : ''}. Immediate supervisor dispatch recommended.`
          : `Bay F28 turnaround is running at ${formatDwell(metrics.avgDockTatSecs)} (${metrics.tatUnderSlaPct}% under the 45-min SLA), avoiding carrier detention penalties.`
      });
    } else {
      items.push({
        tag: 'DOCK SLA',
        tone: 'text-cyan-300 bg-cyan-500/15 border-cyan-500/40',
        text: `Loading Bay F28 is currently idle with ${dockTransits.length} logged dock events and 0 active detention breaches.`
      });
    }

    if (metrics.hazard24hCount > 0 || metrics.ppe24hCount > 0) {
      items.push({
        tag: 'EHS & RISK',
        tone: metrics.hazard24hCount > 0 ? 'text-rose-300 bg-rose-500/15 border-rose-500/40' : 'text-amber-300 bg-amber-500/15 border-amber-500/40',
        text: `${metrics.hazard24hCount} fire/thermal hazard intercept(s) and ${metrics.ppe24hCount} DPDP-redacted PPE compliance event(s) logged in the last 24h requiring EHS review.`
      });
    } else {
      items.push({
        tag: 'EHS & RISK',
        tone: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/40',
        text: `Zero fire/thermal hazards or PPE breaches logged in the last 24h across monitored extrusion and perimeter zones.`
      });
    }

    items.push({
      tag: 'AMC & VAULT',
      tone: metrics.openAmcTickets > 0 || metrics.onlineCams === 0
        ? 'text-amber-300 bg-amber-500/15 border-amber-500/40'
        : 'text-cyan-300 bg-cyan-500/15 border-cyan-500/40',
      text: `${metrics.onlineCams}/${metrics.totalCams} edge sensors live (${metrics.avgUptime}% cumulative 24h uptime; ${metrics.openAmcTickets} open AMC ticket). Edge kill-switch retained ${aggregateBw.savedPct}% raw video on-site while archiving verified crops for multi-year audit lookup.`
    });

    return items;
  }, [metrics, dockTransits.length, aggregateBw.savedPct]);

  const totalCategorized = Math.max(1, metrics.hazardCount + metrics.ppeCount + metrics.fleetCount + metrics.amcCount);
  const scoreRingColor =
    metrics.healthScore >= 85 ? '#34d399' : metrics.healthScore >= 65 ? '#fbbf24' : '#fb7185';
  const circumference = 2 * Math.PI * 52;
  const strokeDashoffset = circumference - (metrics.healthScore / 100) * circumference;

  return (
    <div className="flex-1 overflow-y-auto custom-scrollbar bg-[#020617] p-5 md:p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* TOP EXECUTIVE HEADER */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-cyan-900/70">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 text-[10px] font-mono font-black uppercase tracking-widest">
                GROUP CXO COMMAND BRIEF
              </span>
              <span className="text-[10px] font-mono text-slate-400">
                Live Firebase Rollup • Updated {formatTime(new Date().toISOString())}
              </span>
            </div>
            <h2 className="text-xl md:text-2xl font-black text-white tracking-tight mt-1">
              Manufacturing Operations & Risk Intelligence
            </h2>
          </div>

          <div className="flex items-center gap-2.5 font-mono text-[11px]">
            <button
              onClick={() => onExportMaster('all_plants')}
              className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 font-bold uppercase transition"
            >
              ↓ Export Group CSV
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-bold uppercase transition"
            >
              ← Back to Ops Deck
            </button>
          </div>
        </div>

        {/* ROW 1: PLANT HEALTH SCORE GAUGE + 4 EXECUTIVE KPI CARDS */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Health Score Hero Card */}
          <div className="lg:col-span-4 p-5 rounded-2xl bg-[#051022] border border-cyan-900/70 flex items-center gap-5 shadow-lg">
            <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
              <svg className="w-32 h-32 -rotate-90" viewBox="0 0 120 120">
                <circle cx="60" cy="60" r="52" fill="none" stroke="#0f172a" strokeWidth="10" />
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  fill="none"
                  stroke={scoreRingColor}
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  className="transition-all duration-700"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center font-mono">
                <span className="text-3xl font-black text-white leading-none">{metrics.healthScore}</span>
                <span className="text-[9px] text-slate-400 uppercase mt-1">/ 100 (24H)</span>
              </div>
            </div>

            <div className="flex-1 min-w-0 font-mono space-y-2">
              <div>
                <span className="text-[10px] text-cyan-400 uppercase font-bold block">SIPCOT Plant 01</span>
                <h3 className="text-sm font-black text-white">Live Plant Health</h3>
              </div>
              <div className="space-y-1 text-[10px]">
                <div className="flex justify-between text-slate-300">
                  <span>Dock SLA (30)</span>
                  <b className="text-amber-300">{metrics.dockScore}</b>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>EHS / PPE (30)</span>
                  <b className="text-emerald-300">{metrics.ppeScore}</b>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>Hazard-Free (20)</span>
                  <b className="text-rose-300">{metrics.hazardScore}</b>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>Sensor Uptime (20)</span>
                  <b className="text-cyan-300">{metrics.uptimeScore}</b>
                </div>
              </div>
            </div>
          </div>

          {/* 4 KPI Strip */}
          <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4 font-mono">
            <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/70 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 uppercase font-bold">Operational Risk Index (24h)</span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${metrics.riskColor}`}>
                  {metrics.riskLevel}
                </span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-white">{metrics.recentCount}</span>
                <span className="text-xs text-slate-400 ml-2">alerts (24h) • {alerts.length} vault</span>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">
                {metrics.hazard24hCount} Fire/Hazard • {metrics.ppe24hCount} PPE • {metrics.amc24hCount} AMC SLA
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/70 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 uppercase font-bold">Avg. Loading Bay TAT</span>
                <span className={`text-[10px] font-bold ${metrics.hasDockActivity ? 'text-emerald-300' : 'text-slate-400'}`}>
                  {metrics.hasDockActivity ? `${metrics.tatUnderSlaPct}% Under 45m SLA` : 'Awaiting Dock Activity'}
                </span>
              </div>
              <div className="mt-3">
                <span className={`text-2xl font-black ${metrics.hasDockActivity ? 'text-amber-300' : 'text-slate-400'}`}>
                  {metrics.hasDockActivity ? formatDwell(metrics.avgDockTatSecs) : 'IDLE'}
                </span>
                <span className="text-xs text-slate-400 ml-2">/ 45m 00s target</span>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">
                {dockTransits.length} Dock Events • {gateTransits.length} Gate ANPR Logs
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/70 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 uppercase font-bold">Cumulative 24h Sensor Uptime</span>
                <span className={`text-[10px] font-bold ${metrics.onlineCams > 0 ? 'text-cyan-300' : 'text-amber-300'}`}>
                  {metrics.onlineCams}/{metrics.totalCams} LIVE
                </span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-emerald-300">{metrics.avgUptime}%</span>
                <span className="text-xs text-slate-400 ml-2">across active plant</span>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">
                {metrics.openAmcTickets} Open AMC Ticket(s) • {amcTickets.length} Total Logged
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-[#051022] border border-cyan-900/70 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 uppercase font-bold">Edge Kill-Switch & ROI</span>
                <span className="text-[10px] text-emerald-300 font-bold">{aggregateBw.savedPct}% BW SAVED</span>
              </div>
              <div className="mt-3">
                <span className="text-2xl font-black text-cyan-300">
                  ₹{metrics.estDetentionSavedInr.toLocaleString('en-IN')}
                </span>
                <span className="text-xs text-slate-400 ml-2">est. detention avoided</span>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">
                {aggregateBw.rawMb} MB local → {aggregateBw.cloudKb} KB cloud • Multi-Year Vault Active
              </p>
            </div>
          </div>
        </div>

        {/* ROW 2: AUTO-GENERATED SHIFT BRIEF (7 COLS) + INCIDENT DISTRIBUTION (5 COLS) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 p-5 rounded-2xl bg-[#051022] border border-cyan-900/70 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-black text-cyan-300 uppercase tracking-widest">
                ⚡ Auto-Generated Executive Shift Brief
              </h3>
              <span className="text-[10px] font-mono text-slate-500">Zero-Spreadsheet Decision View</span>
            </div>
            <div className="space-y-2.5">
              {shiftTakeaways.map((item, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl bg-[#020617] border border-cyan-950 flex items-start gap-3"
                >
                  <span className={`px-2 py-0.5 rounded text-[9px] font-mono font-black border shrink-0 mt-0.5 ${item.tone}`}>
                    {item.tag}
                  </span>
                  <p className="text-xs text-slate-200 leading-relaxed">{item.text}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 p-5 rounded-2xl bg-[#051022] border border-cyan-900/70 flex flex-col justify-between gap-4">
            <div>
              <h3 className="text-xs font-mono font-black text-cyan-300 uppercase tracking-widest">
                📊 Risk & Event Distribution
              </h3>
              <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                All-time breakdown of verified edge-to-cloud escalations
              </p>
            </div>

            <div className="space-y-3 font-mono text-[11px]">
              {[
                { label: 'Fire / Thermal Hazard', count: metrics.hazardCount, bar: 'bg-rose-500', text: 'text-rose-300' },
                { label: 'EHS / PPE Compliance', count: metrics.ppeCount, bar: 'bg-emerald-500', text: 'text-emerald-300' },
                { label: 'Fleet & Dock SLA', count: metrics.fleetCount, bar: 'bg-amber-400', text: 'text-amber-300' },
                { label: 'Camera AMC Hardware', count: metrics.amcCount, bar: 'bg-purple-500', text: 'text-purple-300' }
              ].map((row) => {
                const pct = Math.round((row.count / totalCategorized) * 100);
                return (
                  <div key={row.label} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">{row.label}</span>
                      <span className={`font-black ${row.text}`}>{row.count} ({pct}%)</span>
                    </div>
                    <div className="h-2 w-full bg-slate-900 rounded-full overflow-hidden border border-slate-800">
                      <div className={`h-full ${row.bar} transition-all duration-500`} style={{ width: `${Math.max(row.count > 0 ? 6 : 0, pct)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-3 border-t border-cyan-950 flex items-center justify-between text-[10px] font-mono text-slate-400">
              <span>DPDP Redacted Audits: <b className="text-emerald-300">{metrics.dpdpAuditCount}</b></span>
              <span>Blur Rejected: <b className="text-amber-300">{aggregateBw.droppedBlur}</b></span>
            </div>
          </div>
        </div>

        {/* ROW 3: INTERACTIVE "WHAT-IF" DOCK & YARD DIGITAL TWIN SIMULATOR */}
        <div className="p-5 rounded-2xl bg-[#051022] border border-cyan-900/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-cyan-950">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-mono font-black text-cyan-300 uppercase tracking-widest">
                  🎛️ What-If Dock & Yard Simulator
                </h3>
                <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 text-[9px] font-mono font-bold uppercase">
                  Digital Twin Preview
                </span>
              </div>
              <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                Stress-test truck surges, bay outages, and forklift staffing before touching live floor ops (baseline: {simResult.baseServiceMins}m/truck)
              </p>
            </div>
            <button
              onClick={() => {
                setSimArrivals(4);
                setSimBays(2);
                setSimCrew(3);
              }}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[10px] font-mono font-bold uppercase transition"
            >
              Reset Baseline
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            {/* 3 Interactive Sliders */}
            <div className="lg:col-span-6 space-y-3.5 font-mono text-xs">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-300">Incoming Trucks / hr</span>
                  <b className="text-cyan-300">{simArrivals} trucks/hr</b>
                </div>
                <input
                  type="range"
                  min={1}
                  max={12}
                  value={simArrivals}
                  onChange={(e) => setSimArrivals(Number(e.target.value))}
                  className="w-full accent-cyan-400 cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-300">Active Loading Bays</span>
                  <b className="text-amber-300">{simBays} {simBays === 1 ? 'bay' : 'bays'}</b>
                </div>
                <input
                  type="range"
                  min={1}
                  max={6}
                  value={simBays}
                  onChange={(e) => setSimBays(Number(e.target.value))}
                  className="w-full accent-amber-400 cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-300">Crew / Forklift Units</span>
                  <b className="text-emerald-300">{simCrew} {simCrew === 1 ? 'unit' : 'units'}</b>
                </div>
                <input
                  type="range"
                  min={1}
                  max={8}
                  value={simCrew}
                  onChange={(e) => setSimCrew(Number(e.target.value))}
                  className="w-full accent-emerald-400 cursor-pointer"
                />
              </div>
            </div>

            {/* Live Simulated Outputs + Prescriptive Recommendation */}
            <div className="lg:col-span-6 space-y-3 font-mono">
              <div className="grid grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                  <span className="text-[9px] text-slate-400 uppercase block">Projected TAT</span>
                  <span className={`text-xl font-black block mt-1 ${
                    simResult.projectedTatMins > SLA_TARGET_MINS ? 'text-rose-300' : 'text-amber-300'
                  }`}>
                    {simResult.projectedTatMins}m
                  </span>
                  <span className="text-[9px] text-slate-500">
                    {simResult.effectiveServiceMins}m dock + {simResult.queueWaitMins}m wait
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950">
                  <span className="text-[9px] text-slate-400 uppercase block">Bay Load</span>
                  <span className={`text-xl font-black block mt-1 ${
                    simResult.utilizationPct >= 100 ? 'text-rose-300' : simResult.utilizationPct >= 80 ? 'text-amber-300' : 'text-cyan-300'
                  }`}>
                    {simResult.utilizationPct}%
                  </span>
                  <span className="text-[9px] text-slate-500">cap {simResult.capacityPerHr} trk/hr</span>
                </div>

                <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950 flex flex-col justify-between">
                  <span className="text-[9px] text-slate-400 uppercase block">45m SLA Risk</span>
                  <span className={`mt-1.5 inline-block w-fit px-2 py-0.5 rounded-full text-[10px] font-black border ${simResult.riskBadge}`}>
                    {simResult.risk}
                  </span>
                  <span className="text-[9px] text-slate-500 mt-1">target ≤ {SLA_TARGET_MINS}m</span>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#020617] border border-cyan-950 flex items-start gap-2.5">
                <span className={`px-2 py-0.5 rounded text-[9px] font-black border shrink-0 mt-0.5 ${simResult.riskBadge}`}>
                  PRESCRIPTIVE
                </span>
                <p className="text-[11px] font-sans text-slate-200 leading-relaxed">
                  {simResult.recommendation}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* ROW 4: UNIFIED MULTI-PLANT GROUP COMMAND MATRIX */}
        <div className="rounded-2xl bg-[#051022] border border-cyan-900/70 overflow-hidden">
          <div className="px-5 py-3.5 bg-[#061529] border-b border-cyan-900/70 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-mono font-black text-cyan-300 uppercase tracking-widest">
                🌐 Unified Group-Wide Facility Matrix ({plants.length} Units)
              </h3>
              <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                Single-pane CXO visibility across manufacturing plants — zero siloed local NVRs
              </p>
            </div>
            <span className="text-[10px] font-mono px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold">
              Multi-Year Event Vault Enabled
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="bg-[#020617] text-slate-400 text-[10px] uppercase border-b border-cyan-950">
                <tr>
                  <th className="px-4 py-3">Facility Unit</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Health Score</th>
                  <th className="px-4 py-3">Avg. Dock TAT</th>
                  <th className="px-4 py-3">24h Uptime</th>
                  <th className="px-4 py-3">Risk</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cyan-950/60">
                {plants.map((p) => {
                  const isLivePlant = p.status === 'ONLINE';
                  const isEdgeOnline = isLivePlant && metrics.onlineCams > 0;
                  return (
                    <tr key={p.id} className="hover:bg-cyan-950/25 transition">
                      <td className="px-4 py-3">
                        <span className="font-black text-white block">{p.name}</span>
                        <span className="text-[10px] text-cyan-400">{p.code} • {p.cameras.length} Edge Nodes</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[9px] font-black border ${
                          isEdgeOnline
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : isLivePlant
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}>
                          {isEdgeOnline
                            ? '● LIVE TELEMETRY'
                            : isLivePlant
                              ? '● EDGE OFFLINE'
                              : 'STANDBY / COMMISSIONING'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-black text-white">
                        {isLivePlant ? `${metrics.healthScore} / 100` : '—'}
                      </td>
                      <td className={`px-4 py-3 font-bold ${isLivePlant && !metrics.hasDockActivity ? 'text-slate-400' : 'text-amber-300'}`}>
                        {isLivePlant ? (metrics.hasDockActivity ? formatDwell(metrics.avgDockTatSecs) : 'IDLE') : '—'}
                      </td>
                      <td className="px-4 py-3 text-emerald-300 font-bold">
                        {isLivePlant ? `${metrics.avgUptime}%` : '—'}
                      </td>
                      <td className="px-4 py-3">
                        {isLivePlant ? (
                          <span className={`px-2 py-0.5 rounded text-[9px] font-black border ${metrics.riskColor}`}>
                            {metrics.riskLevel}
                          </span>
                        ) : (
                          <span className="text-slate-500 text-[10px]">BASELINE</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => {
                            onClose();
                            onOpenPlant(p.id);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 text-[10px] font-black uppercase transition"
                        >
                          Open Deck →
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}