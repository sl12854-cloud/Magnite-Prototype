'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { num } from '@/lib/format';
import {
  ACCOUNT_TYPES, EMPTY_FILTERS, EXCLUSION_LABEL, PRODUCTS, REGIONS, REGION_NAMES,
  chipsFor, defaultPicks, parseAudience, productName, summarize,
  type Client, type ContactExclusion, type Risk, type Summary, type TargetFilters, type TargetResult,
} from '@/lib/targeting';
import { findTargets } from './targeting';

type Show = 'all' | 'picked' | 'hold';

const DAY_OPTIONS = [null, 30, 60, 90, 180] as const;
const CONTACT_OPTIONS = [null, 7, 14, 30, 60] as const;
const RANK_OPTIONS = [null, 10, 40, 100] as const;
const RISKS: Risk[] = ['Low', 'Medium', 'High'];

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/**
 * B2 step 1. Marketing narrows the client base with plain language or the
 * filter panel, sees every matching client with its reachable contacts, and
 * ticks the ones the campaign goes to. Clients sales should handle themselves
 * (premium, renewal in progress, contract in termination) start unticked with
 * the reason shown.
 */
export function TargetPicker(props: {
  initialQuery: string;
  initialFilters: TargetFilters | null;
  initialResult: TargetResult | null;
  onChange: (s: Summary, clients: Client[], picks: Record<string, boolean>) => void;
}) {
  const [query, setQuery] = useState(props.initialQuery);
  const [filters, setFilters] = useState<TargetFilters>(props.initialFilters ?? EMPTY_FILTERS);
  const [result, setResult] = useState<TargetResult | null>(props.initialResult);
  const [picks, setPicks] = useState<Record<string, boolean>>(() => (props.initialResult ? defaultPicks(props.initialResult.clients) : {}));
  const [show, setShow] = useState<Show>('all');
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [panel, setPanel] = useState(props.initialResult === null);
  const [pending, start] = useTransition();
  const req = useRef(0);

  const clients = result?.clients ?? [];
  const summary = useMemo(() => summarize(clients, picks), [clients, picks]);
  const onChange = props.onChange;
  useEffect(() => { if (result) onChange(summary, clients, picks); }, [result, summary, clients, picks, onChange]);

  /** Re-run the filters. Picks the user already made on clients still in the list are kept. */
  const run = (f: TargetFilters) => {
    setFilters(f);
    const id = ++req.current;
    start(async () => {
      const r = await findTargets(f);
      if (id !== req.current) return; // a newer run started
      setResult(r);
      setPicks((prev) => {
        const fresh = defaultPicks(r.clients);
        for (const c of r.clients) if (c.id in prev) fresh[c.id] = prev[c.id];
        return fresh;
      });
    });
  };

  const build = () => run(parseAudience(query));
  const set = (patch: Partial<TargetFilters>) => run({ ...filters, ...patch });

  const visible = clients.filter((c) => {
    if (show === 'picked' && !picks[c.id]) return false;
    if (show === 'hold' && !c.holdReason) return false;
    if (find && !`${c.name} ${c.ownerName} ${c.country}`.toLowerCase().includes(find.toLowerCase())) return false;
    return true;
  });
  const setAll = (v: boolean) => setPicks((p) => ({ ...p, ...Object.fromEntries(visible.map((c) => [c.id, v && c.reachable.length > 0])) }));

  const excludedTotal = (Object.keys(summary.excluded) as ContactExclusion[]).reduce((s, k) => s + summary.excluded[k], 0);

  return (
    <div className="targeting">
      <form className="query-box" onSubmit={(e) => { e.preventDefault(); build(); }}>
        <span className="spark" aria-hidden="true">✦</span>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Describe the clients, e.g. “Publishers not using Magnite Link, active in the last 90 days”"
          aria-label="Audience in plain language"
        />
        <button className="btn btn-dark" type="submit" disabled={!query.trim() || pending}>{pending ? 'Building…' : result ? 'Rebuild list' : 'Build list'}</button>
      </form>

      <div className="chip-row">
        {chipsFor(filters).map((c) => (
          <span key={c.label} className={'chip' + (c.required ? ' chip-required' : '')}>{c.label}</span>
        ))}
        <button type="button" className="linkish" aria-expanded={panel} onClick={() => setPanel((v) => !v)}>{panel ? 'Hide filters' : 'Edit filters'}</button>
      </div>

      {panel && (
        <div className="filter-grid" aria-label="Audience filters">
          <FilterGroup label="Client type">
            {ACCOUNT_TYPES.map((t) => <Toggle key={t} on={filters.accountTypes.includes(t)} onClick={() => set({ accountTypes: toggle(filters.accountTypes, t) })}>{t === 'Demand' ? 'Demand / DSP' : t}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Region">
            {REGIONS.map((r) => <Toggle key={r} on={filters.regions.includes(r)} onClick={() => set({ regions: toggle(filters.regions, r) })}>{REGION_NAMES[r]}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Already uses">
            {PRODUCTS.map((p) => (
              <Toggle key={p.code} on={filters.usesProducts.includes(p.code)}
                onClick={() => set({ usesProducts: toggle(filters.usesProducts, p.code), notUsingProducts: filters.notUsingProducts.filter((x) => x !== p.code) })}>{p.name}</Toggle>
            ))}
          </FilterGroup>
          <FilterGroup label="Not using yet">
            {PRODUCTS.map((p) => (
              <Toggle key={p.code} on={filters.notUsingProducts.includes(p.code)}
                onClick={() => set({ notUsingProducts: toggle(filters.notUsingProducts, p.code), usesProducts: filters.usesProducts.filter((x) => x !== p.code) })}>{p.name}</Toggle>
            ))}
          </FilterGroup>
          <FilterGroup label="Streaming active in last">
            {DAY_OPTIONS.map((d) => <Toggle key={String(d)} on={filters.activeWithinDays === d} onClick={() => set({ activeWithinDays: d })}>{d === null ? 'Any time' : `${d} days`}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Skip anyone contacted in last">
            {CONTACT_OPTIONS.map((d) => <Toggle key={String(d)} on={filters.notContactedWithinDays === d} onClick={() => set({ notContactedWithinDays: d })}>{d === null ? 'Don’t skip' : `${d} days`}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Revenue rank">
            {RANK_OPTIONS.map((d) => <Toggle key={String(d)} on={filters.topRevenueRank === d} onClick={() => set({ topRevenueRank: d })}>{d === null ? 'Any' : `Top ${d}`}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Open renewal at risk">
            {RISKS.map((r) => <Toggle key={r} on={filters.renewalRisk.includes(r)} onClick={() => set({ renewalRisk: toggle(filters.renewalRisk, r) })}>{r}</Toggle>)}
          </FilterGroup>
          <FilterGroup label="Contacts">
            <Toggle on={!filters.primaryOnly} onClick={() => set({ primaryOnly: false })}>Everyone reachable</Toggle>
            <Toggle on={filters.primaryOnly} onClick={() => set({ primaryOnly: true })}>Primary contact only</Toggle>
          </FilterGroup>
          <div className="filter-foot">
            <button type="button" className="linkish" onClick={() => run(EMPTY_FILTERS)}>Clear all filters</button>
            <span className="muted-2 small">Consent and country are always required and cannot be turned off.</span>
          </div>
        </div>
      )}

      {!result ? (
        <p className="muted small">Describe the clients above or open the filters, then build the list. Consent and country are always required.</p>
      ) : (
        <>
          <div className="stats" aria-live="polite">
            <span><b>{num(summary.picked)}</b> of {num(summary.matched)} clients picked</span>
            <span><b>{num(summary.contacts)}</b> contacts will get the email</span>
            <span><b className="amber">{num(summary.onHold)}</b> held back for sales</span>
            <span><b className="red">{num(excludedTotal)}</b> contacts excluded</span>
            {pending && <span className="muted-2">Updating…</span>}
          </div>
          {excludedTotal > 0 && (
            <p className="note">
              Excluded from picked clients:{' '}
              {(Object.keys(summary.excluded) as ContactExclusion[]).filter((k) => summary.excluded[k]).map((k, i) => (
                <span key={k}>{i ? ' · ' : ''}{num(summary.excluded[k])} {EXCLUSION_LABEL[k]}</span>
              ))}
            </p>
          )}

          <div className="picker-bar">
            <label className="field">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8C8C8C" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
              <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a client or owner" aria-label="Find a client or owner" />
            </label>
            <div className="seg" role="tablist" aria-label="Show">
              {(['all', 'picked', 'hold'] as Show[]).map((s) => (
                <button key={s} type="button" role="tab" aria-selected={show === s} className={show === s ? 'on' : ''} onClick={() => setShow(s)}>
                  {s === 'all' ? `All ${clients.length}` : s === 'picked' ? `Picked ${summary.picked}` : `Held back ${summary.onHold}`}
                </button>
              ))}
            </div>
            <span className="spacer" />
            <button type="button" className="linkish" onClick={() => setAll(true)}>Pick all shown</button>
            <button type="button" className="linkish" onClick={() => setAll(false)}>Clear shown</button>
          </div>

          <div className="table-wrap flat picker-table">
            <table>
              <thead>
                <tr>
                  <th aria-label="Picked" />
                  <th>Client</th>
                  <th>Type</th>
                  <th>Region</th>
                  <th>Live products</th>
                  <th>Account owner</th>
                  <th className="num">Reachable</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <ClientRow key={c.id} c={c} picked={!!picks[c.id]} open={open === c.id}
                    onPick={(v) => setPicks((p) => ({ ...p, [c.id]: v }))}
                    onOpen={() => setOpen((o) => (o === c.id ? null : c.id))} />
                ))}
                {visible.length === 0 && <tr><td colSpan={8} className="empty">No clients match. Loosen a filter above.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function ClientRow({ c, picked, open, onPick, onOpen }: { c: Client; picked: boolean; open: boolean; onPick: (v: boolean) => void; onOpen: () => void }) {
  const none = c.reachable.length === 0;
  return (
    <>
      <tr className={picked ? 'picked' : 'unpicked'}>
        <td>
          <input type="checkbox" checked={picked} disabled={none} onChange={(e) => onPick(e.target.checked)}
            aria-label={`${picked ? 'Remove' : 'Add'} ${c.name}`} title={none ? 'No contact at this client can be emailed' : undefined} />
        </td>
        <td>
          <button type="button" className="row-toggle" aria-expanded={open} onClick={onOpen}>{c.name}</button>
          {c.revenueRank != null && <span className="rank">#{c.revenueRank}</span>}
        </td>
        <td>{c.type}</td>
        <td>{REGION_NAMES[c.region] ?? c.region} · {c.country}</td>
        <td className="muted-2">{c.products.length ? c.products.map(productName).join(', ') : '—'}</td>
        <td>{c.ownerName}</td>
        <td className="num">{c.reachable.length} <span className="muted-2">/ {c.totalContacts}</span></td>
        <td>{c.holdReason ? <span className="pill pill-amber" title="Unticked by default; tick to include anyway">{c.holdReason}</span> : none ? <span className="muted-2">No reachable contact</span> : null}</td>
      </tr>
      {open && (
        <tr className="detail-row">
          <td />
          <td colSpan={7}>
            {c.reachable.length ? (
              <ul className="contact-list">
                {c.reachable.slice(0, 8).map((p) => (
                  <li key={p.id}><b>{p.name}</b> <span className="muted-2">{p.title ?? ''} · {p.email}{p.isPrimary ? ' · primary' : ''}</span></li>
                ))}
                {c.reachable.length > 8 && <li className="muted-2">and {c.reachable.length - 8} more</li>}
              </ul>
            ) : null}
            <p className="note">
              Not emailed:{' '}
              {(Object.keys(c.excluded) as ContactExclusion[]).filter((k) => c.excluded[k]).map((k, i) => <span key={k}>{i ? ' · ' : ''}{c.excluded[k]} {EXCLUSION_LABEL[k]}</span>)}
              {Object.values(c.excluded).every((v) => v === 0) && 'nobody'}
            </p>
          </td>
        </tr>
      )}
    </>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="filter-group" role="group" aria-label={label}>
      <span className="filter-label">{label}</span>
      <div className="chip-row">{children}</div>
    </div>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={on} className={'chip chip-btn' + (on ? ' on' : '')} onClick={onClick}>{children}</button>;
}
