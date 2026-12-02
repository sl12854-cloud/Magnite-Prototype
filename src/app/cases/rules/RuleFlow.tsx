"use client";

import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition,
  type DragEvent, type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";
import { DEFAULT_THRESHOLD, NEEDS_REVIEW, ROUTABLE_QUEUES } from "@/lib/router/queues";
import { TEAM_BY_QUEUE } from "@/lib/router/teams";
import { domainOf, isGenericMailbox } from "@/lib/directory-util";
import {
  BOOST, RULE_KINDS, RULE_MODES, conflictsWithHistory, isBoost, localPartOf, normaliseRuleValue, previewRules,
  type Guess, type History, type RuleKind, type RuleMode,
} from "@/lib/router/ruleMatch";
import { routeInbox } from "../actions";
import { createRule, historyFor, moveRule, removeRule, resetDemoInbox, setRuleMode, type BoardRule } from "./actions";

export type Suggestion = { kind: "domain"; value: string; queue: string; evidence: number; sampleSubjects: string[] };
export type Candidate = { kind: "domain" | "sender"; value: string; label: string | null; cases: number; waiting: number };
export type SampleCase = {
  id: string;
  caseNumber: string;
  fromEmail: string;
  subject: string;
  body: string | null;
  account: string | null;
  actualQueue: string | null;
  /** What the scorer makes of it, before the threshold. */
  guess: Guess | null;
  intent: string | null;
};

/**
 * The rules flow: a node canvas for "Route with rules only".
 *
 *   support@ inbox ──▶ rule #1 ──match──▶ queue
 *                        │ no match
 *                        ▼
 *                      rule #2 ──match──▶ queue
 *                        │ no match
 *                        ▼
 *                      scorer ──▶ queues it is sure about
 *                             ──below 70%──▶ Needs review
 *
 * The chain order is the real evaluation order (sender, mailbox, domain,
 * keyword), so what the canvas shows is what routing does. Every email on the
 * canvas carries the scorer's guess from the server, so the preview is the
 * same decision Run will make. Rules are saved the moment they have a value
 * and a queue; node positions and the viewport live in localStorage.
 */
type FlowRule = BoardRule & {
  draft: boolean; // not in the database yet
  saved: { kind: string; value: string; queue: string; mode: string } | null;
};
type Pos = { x: number; y: number };
type Size = { w: number; h: number };
type PortSpec = { side: "top" | "bottom" | "left" | "right"; fx?: number; py?: number; fromBottom?: number };
type PortPos = Pos & { dir: [number, number] };
/** One table for the wire maths and the <Port> placement, so they cannot drift apart. */
const PORTS = {
  in: { side: "left", py: 58 } as PortSpec,
  inboxOut: { side: "right", py: 112 } as PortSpec,
  match: { side: "right", fromBottom: 46 } as PortSpec,
  nomatch: { side: "bottom", fx: 0.5 } as PortSpec,
  scorerHit: { side: "right", fromBottom: 84 } as PortSpec,
  scorerReview: { side: "right", fromBottom: 40 } as PortSpec,
  queueIn: { side: "left", py: 72 } as PortSpec,
};
type Drag =
  | { type: "node"; id: string; sx: number; sy: number; ox: number; oy: number }
  | { type: "pan"; sx: number; sy: number; ox: number; oy: number }
  | { type: "wire"; ruleId: string; x: number; y: number };

const TARGETS = [...ROUTABLE_QUEUES, NEEDS_REVIEW] as const;
const ORDER: Record<string, number> = { sender: 0, mailbox: 1, domain: 2, keyword: 3 };
const KIND_LABEL: Record<string, string> = { sender: "Sender", mailbox: "Mailbox", domain: "Domain", keyword: "Keyword" };
const KIND_HELP: Record<string, string> = {
  sender: "Mail from exactly this address.",
  mailbox: "Mail from this mailbox name at any company: ap@, legal@, adops@. The mailbox usually says what the mail is about; the company does not.",
  domain: "Mail from anyone at this domain. Right for Magnite's own staff; a client domain sends every kind of mail.",
  keyword: "Mail with this phrase in the subject or body.",
};
const KIND_PLACEHOLDER: Record<string, string> = { sender: "ap@harborlightnews.com", mailbox: "ap", domain: "magnite.com", keyword: "reporting api" };
const MODE_LABEL: Record<string, string> = { always: "Always route there", boost: `Boost the scorer by ${BOOST} when it agrees` };
const MIME = "application/x-routing-rule";
const STORE = "mandala.rules-flow.v2";

// Default layout, in canvas units.
const X = { inbox: 40, chain: 460, queues: 980 };
const GAP = { rule: 28, queue: 20 };
const EST = { rule: 470, queue: 215 };
const INBOX_Y = 90;
const QUEUE_Y = 60;
const CANVAS_PAD = 400;

const nid = { inbox: "inbox", scorer: "scorer", queue: (q: string) => `queue:${q}` };
const uid = () => `tmp-${Math.random().toString(36).slice(2, 9)}`;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const hkey = (r: { kind: string; value: string }) => `${r.kind}:${normaliseRuleValue(r.kind, r.value)}`;

function readStore(): { pos: Record<string, Pos>; pan: Pos; zoom: number } | null {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function RuleFlow(props: {
  initialRules: BoardRule[];
  initialHistory: Record<string, History>;
  suggestions: Suggestion[];
  candidates: Candidate[];
  sample: SampleCase[];
  sampleIsInbox: boolean;
  waiting: number;
}) {
  const [rules, setRules] = useState<FlowRule[]>(() =>
    props.initialRules.map((r) => ({ ...r, draft: false, saved: { kind: r.kind, value: r.value, queue: r.queue, mode: r.mode } })),
  );
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  const [pos, setPos] = useState<Record<string, Pos>>({});
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [pan, setPan] = useState<Pos>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hoverQueue, setHoverQueue] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [history, setHistory] = useState<Record<string, History>>(props.initialHistory);
  const asked = useRef(new Set(Object.keys(props.initialHistory)));
  const [, start] = useTransition();
  const root = useRef<HTMLDivElement>(null);

  // --------------------------------------------------------------- chain
  /** Rules in evaluation order. Drafts sit where they would go once saved. */
  const chain = useMemo(
    () => rules.map((r, i) => ({ r, i })).sort((a, b) => (ORDER[a.r.kind] ?? 9) - (ORDER[b.r.kind] ?? 9) || a.i - b.i).map((x) => x.r),
    [rules],
  );
  const live = useMemo(() => rules.filter((r) => !r.draft && r.active), [rules]);
  const preview = useMemo(() => previewRules(live, props.sample), [live, props.sample]);
  const n = props.sample.length;
  /** What the scorer alone would get to a team: the number the rules are measured against. */
  const unaided = props.sample.filter((c) => c.guess && c.guess.confidence >= c.guess.bar).length;
  const reachScorer = n - preview.caught;
  const scorerTo = useMemo(() => {
    const out: Record<string, number> = {};
    for (const d of Object.values(preview.byCase)) if (d.via === "model" && d.queue) out[d.queue] = (out[d.queue] ?? 0) + 1;
    return out;
  }, [preview]);
  const taken = (q: string) => Object.values(preview.byCase).filter((d) => d.queue === q).length;

  // ------------------------------------------------------------- history
  // Where mail matching each rule went before. Saved rules arrive with it;
  // anything typed on the canvas asks the server once per (kind, value).
  useEffect(() => {
    for (const r of rules) {
      const v = normaliseRuleValue(r.kind, r.value);
      if (!v) continue;
      const k = `${r.kind}:${v}`;
      if (asked.current.has(k)) continue;
      asked.current.add(k);
      historyFor(r.kind, v).then((h) => setHistory((hs) => ({ ...hs, [k]: h }))).catch(() => undefined);
    }
  }, [rules]);

  // ------------------------------------------------------------ positions
  useEffect(() => {
    const s = readStore();
    if (s) { setPos(s.pos ?? {}); setPan(s.pan ?? { x: 0, y: 0 }); setZoom(s.zoom ?? 1); }
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    try { localStorage.setItem(STORE, JSON.stringify({ pos, pan, zoom })); } catch { /* storage full or blocked: positions just will not persist */ }
  }, [pos, pan, zoom, hydrated]);

  const size = (id: string): Size => sizes[id] ?? { w: 320, h: 160 };
  /** Stack a column of nodes by their real heights, so nothing overlaps whatever is in each card. */
  const stack = (ids: string[], top: number, gap: number, est: number) => {
    const out: Record<string, number> = {};
    let y = top;
    for (const id of ids) { out[id] = y; y += (sizes[id]?.h ?? est) + gap; }
    return out;
  };
  const chainY = stack([...chain.map((r) => r.id), nid.scorer], INBOX_Y, GAP.rule, EST.rule);
  const queueY = stack(TARGETS.map(nid.queue), QUEUE_Y, GAP.queue, EST.queue);
  const defaultPos = (id: string): Pos => {
    if (id === nid.inbox) return { x: X.inbox, y: INBOX_Y };
    if (id.startsWith("queue:")) return { x: X.queues, y: queueY[id] ?? QUEUE_Y };
    return { x: X.chain, y: chainY[id] ?? INBOX_Y };
  };
  const at = (id: string): Pos => pos[id] ?? defaultPos(id);

  // The browser would pinch-zoom the page on ctrl+wheel; the canvas zooms instead.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const h = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  // Node sizes, for the wire endpoints.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setSizes((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.node;
          if (!id) continue;
          const w = Math.round(e.borderBoxSize?.[0]?.inlineSize ?? (e.target as HTMLElement).offsetWidth);
          const h = Math.round(e.borderBoxSize?.[0]?.blockSize ?? (e.target as HTMLElement).offsetHeight);
          if (prev[id]?.w !== w || prev[id]?.h !== h) { next[id] = { w, h }; changed = true; }
        }
        return changed ? next : prev;
      });
    });
    el.querySelectorAll<HTMLElement>("[data-node]").forEach((n) => ro.observe(n));
    return () => ro.disconnect();
  }, [rules.length]);

  // ---------------------------------------------------------------- ports
  /** Where a port sits on a card, and which way its wire leaves. Mirrors the <Port> CSS. */
  const portPos = (id: string, spec: PortSpec): PortPos => {
    const p = at(id), s = size(id);
    switch (spec.side) {
      case "top": return { x: p.x + s.w * (spec.fx ?? 0.5), y: p.y, dir: [0, -1] };
      case "bottom": return { x: p.x + s.w * (spec.fx ?? 0.5), y: p.y + s.h, dir: [0, 1] };
      case "left": return { x: p.x, y: p.y + (spec.fromBottom != null ? s.h - spec.fromBottom : spec.py ?? s.h / 2), dir: [-1, 0] };
      case "right": return { x: p.x + s.w, y: p.y + (spec.fromBottom != null ? s.h - spec.fromBottom : spec.py ?? s.h / 2), dir: [1, 0] };
    }
  };
  const wire = (a: PortPos, b: PortPos) => {
    const k = Math.max(50, Math.hypot(b.x - a.x, b.y - a.y) * 0.4);
    const c1 = { x: a.x + a.dir[0] * k, y: a.y + a.dir[1] * k }, c2 = { x: b.x + b.dir[0] * k, y: b.y + b.dir[1] * k };
    // Midpoint of the cubic, for the count label.
    const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
    return { d: `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`, mid };
  };
  const portIn = (id: string) => portPos(id, id.startsWith("queue:") ? PORTS.queueIn : PORTS.in);

  // ----------------------------------------------------------- mutations
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Something went wrong. Reload to see the saved rules.");
  const settle = (id: string, saved: BoardRule, fallback?: Pos) => {
    setRules((rs) => rs.map((r) => (r.id === id ? { ...saved, draft: false, saved: { kind: saved.kind, value: saved.value, queue: saved.queue, mode: saved.mode } } : r)));
    if (saved.id !== id) setPos((p) => { const n = { ...p }; const was = p[id] ?? fallback; if (was) n[saved.id] = was; delete n[id]; return n; });
  };

  /** Apply an edit to a rule node and save it if it is complete. */
  const commit = (id: string, patch: Partial<Pick<FlowRule, "kind" | "value" | "queue" | "mode">>) => {
    setError(null);
    const cur = rulesRef.current.find((r) => r.id === id);
    if (!cur) return;
    const next = { ...cur, ...patch };
    setRules((rs) => rs.map((r) => (r.id === id ? next : r)));
    const value = normaliseRuleValue(next.kind, next.value);
    if (!value || !next.queue) return; // still a draft

    // Same kind and value as another saved node: that is the same rule, so move it instead and drop this node.
    const twin = rulesRef.current.find((r) => r.id !== id && !r.draft && r.kind === next.kind && r.value === value);
    if (twin) {
      setRules((rs) => rs.filter((r) => r.id !== id));
      setPos((p) => { const n = { ...p }; delete n[id]; return n; });
      return commit(twin.id, { queue: next.queue, mode: next.mode });
    }

    const identityChanged = !next.saved || next.saved.kind !== next.kind || next.saved.value !== value;
    const queueChanged = !next.saved || next.saved.queue !== next.queue;
    const modeChanged = !next.saved || next.saved.mode !== next.mode;
    if (!identityChanged && !queueChanged && !modeChanged) return;

    start(async () => {
      try {
        let saved: BoardRule;
        if (identityChanged || (queueChanged && modeChanged)) {
          if (identityChanged && !next.draft) await removeRule(id);
          saved = await createRule({ kind: next.kind, value, queue: next.queue, mode: next.mode });
        } else if (queueChanged) {
          saved = await moveRule(id, next.queue);
        } else {
          saved = await setRuleMode(id, next.mode);
        }
        settle(id, saved);
      } catch (e) { fail(e); }
    });
  };

  const addRule = (kind: RuleKind, value = "", queue = "", where?: Pos, origin?: "suggested", evidence?: number, mode: RuleMode = "always") => {
    setMenu(false);
    const id = uid();
    const node: FlowRule = { id, kind, value, queue, mode, origin: origin ?? "manual", evidence: evidence ?? 0, active: true, draft: true, saved: null };
    setRules((rs) => [...rs, node]);
    const p = where ?? { x: X.chain, y: chainY[nid.scorer] ?? INBOX_Y };
    setPos((ps) => ({ ...ps, [id]: p }));
    rulesRef.current = [...rulesRef.current, node];
    if (value && queue) {
      // Everything known (a suggestion, or a chip dropped on a queue): save at once.
      start(async () => {
        try { settle(id, await createRule({ kind, value, queue, mode, origin, evidence }), p); } catch (e) { fail(e); }
      });
    }
  };

  const remove = (id: string) => {
    setError(null);
    const gone = rulesRef.current.find((r) => r.id === id);
    setRules((rs) => rs.filter((r) => r.id !== id));
    setPos((p) => { const n = { ...p }; delete n[id]; return n; });
    if (gone && !gone.draft) start(async () => { try { await removeRule(id); } catch (e) { fail(e); } });
  };

  // -------------------------------------------------------- pointer logic
  const toCanvas = (clientX: number, clientY: number): Pos => {
    const r = root.current!.getBoundingClientRect();
    return { x: (clientX - r.left - pan.x) / zoom, y: (clientY - r.top - pan.y) / zoom };
  };
  const isField = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input, select, textarea, button, a, [draggable=true]");

  const downNode = (id: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || isField(e.target)) return;
    e.stopPropagation();
    const p = at(id);
    setDrag({ type: "node", id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y });
  };
  const downCanvas = (e: ReactPointerEvent) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || !(t.classList.contains("fl-canvas") || t.classList.contains("fl-world"))) return;
    setDrag({ type: "pan", sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y });
    setMenu(false);
  };
  const downPort = (ruleId: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setDrag({ type: "wire", ruleId, ...toCanvas(e.clientX, e.clientY) });
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag) return;
    if (drag.type === "node") {
      setPos((p) => ({ ...p, [drag.id]: { x: drag.ox + (e.clientX - drag.sx) / zoom, y: drag.oy + (e.clientY - drag.sy) / zoom } }));
    } else if (drag.type === "pan") {
      setPan({ x: drag.ox + (e.clientX - drag.sx), y: drag.oy + (e.clientY - drag.sy) });
    } else {
      setDrag({ ...drag, ...toCanvas(e.clientX, e.clientY) });
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      setHoverQueue(el?.closest<HTMLElement>("[data-queue]")?.dataset.queue ?? null);
    }
  };
  const up = (e: ReactPointerEvent) => {
    if (drag?.type === "wire") {
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const q = el?.closest<HTMLElement>("[data-queue]")?.dataset.queue;
      if (q) commit(drag.ruleId, { queue: q });
    }
    setDrag(null);
    setHoverQueue(null);
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const r = root.current!.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const z = clamp(zoom * (e.deltaY > 0 ? 0.9 : 1.1), 0.4, 1.6);
      setPan({ x: mx - ((mx - pan.x) / zoom) * z, y: my - ((my - pan.y) / zoom) * z });
      setZoom(z);
    } else {
      setPan({ x: pan.x - e.deltaX, y: pan.y - e.deltaY });
    }
  };
  const zoomBy = (f: number) => {
    const el = root.current!;
    const mx = el.clientWidth / 2, my = el.clientHeight / 2;
    const z = clamp(zoom * f, 0.4, 1.6);
    setPan({ x: mx - ((mx - pan.x) / zoom) * z, y: my - ((my - pan.y) / zoom) * z });
    setZoom(z);
  };
  const resetView = () => { setPan({ x: 0, y: 0 }); setZoom(1); setPos({}); };

  // Chips dragged out of the inbox node (HTML5 drag, so they can also land on a queue node).
  const chipStart = (kind: RuleKind, value: string) => (e: DragEvent) => {
    e.stopPropagation();
    e.dataTransfer.setData(MIME, JSON.stringify({ kind, value }));
    e.dataTransfer.effectAllowed = "copy";
  };
  const allowDrop = (e: DragEvent) => { if (e.dataTransfer.types.includes(MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } };
  const dropOnCanvas = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes(MIME)) return;
    e.preventDefault();
    const { kind, value } = JSON.parse(e.dataTransfer.getData(MIME)) as { kind: RuleKind; value: string };
    const q = (e.target as HTMLElement).closest<HTMLElement>("[data-queue]")?.dataset.queue ?? "";
    const p = toCanvas(e.clientX, e.clientY);
    // A mailbox name is a hint about the subject, not the answer, so it starts as a boost.
    addRule(kind, value, q, q ? undefined : { x: p.x - 160, y: p.y - 20 }, undefined, undefined, kind === "mailbox" ? "boost" : "always");
  };

  // ---------------------------------------------------------------- wires
  type Wire = { key: string; d: string; mid: Pos; hot?: boolean; warn?: boolean; count?: number };
  const wires: Wire[] = [];
  const push = (key: string, a: PortPos, b: PortPos, extra: Partial<Wire> = {}) => { const w = wire(a, b); wires.push({ key, ...w, ...extra }); };
  push("inbox", portPos(nid.inbox, PORTS.inboxOut), portIn(chain[0]?.id ?? nid.scorer), { hot: n > 0, count: n || undefined });
  chain.forEach((r, i) => {
    const touched = preview.byRule[r.id] ?? 0;
    const warn = conflictsWithHistory(history[hkey(r)], r.queue);
    if (r.queue) push(`m:${r.id}`, portPos(r.id, PORTS.match), portIn(nid.queue(r.queue)), { hot: touched > 0, warn, count: touched || undefined });
    const next = chain[i + 1]?.id ?? nid.scorer;
    push(`n:${r.id}`, portPos(r.id, PORTS.nomatch), portIn(next));
  });
  for (const q of TARGETS) {
    const c = scorerTo[q] ?? 0;
    if (q === NEEDS_REVIEW) push("scorer:review", portPos(nid.scorer, PORTS.scorerReview), portIn(nid.queue(q)), { hot: c > 0, count: c || undefined });
    else if (c > 0) push(`scorer:${q}`, portPos(nid.scorer, PORTS.scorerHit), portIn(nid.queue(q)), { hot: true, count: c });
  }
  const tempWire = drag?.type === "wire" ? wire(portPos(drag.ruleId, PORTS.match), { x: drag.x, y: drag.y, dir: [-1, 0] }).d : null;

  // World extent, so the canvas can scroll past the last node.
  const extent = useMemo(() => {
    const ids = [nid.inbox, nid.scorer, ...TARGETS.map(nid.queue), ...rules.map((r) => r.id)];
    let w = 0, h = 0;
    for (const id of ids) { const p = at(id), s = size(id); w = Math.max(w, p.x + s.w); h = Math.max(h, p.y + s.h); }
    return { w: w + CANVAS_PAD, h: h + CANVAS_PAD };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos, sizes, rules, chain]);

  const freeSuggestions = props.suggestions.filter((s) => !rules.some((r) => r.kind === "domain" && r.value === s.value));
  const queueRules = (q: string) => rules.filter((r) => r.queue === q);

  return (
    <div
      ref={root}
      className={`fl${drag ? ` dragging ${drag.type}` : ""}`}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onWheel={onWheel}
      onDragOver={allowDrop}
      onDrop={dropOnCanvas}
    >
      {/* ------------------------------------------------ toolbar */}
      <div className="fl-bar">
        <div className="fl-bar-group">
          <Link href="/cases" className="fl-home" aria-label="Back to cases" title="Back to cases">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg>
          </Link>
          <span className="fl-title">Route with rules only</span>
          <span className="fl-sub">{live.length} rule{live.length === 1 ? "" : "s"} · {props.waiting} waiting in support@</span>
        </div>
        {n > 0 && (
          <div className="fl-bar-group fl-kpi" title="Emails whose final queue is a team, so nobody had to read them first. That is the number that moves time to first assignment.">
            <b>{preview.toTeam} of {n}</b>
            <span>reach a team without a person</span>
            <small>{preview.toTeam === unaided ? `same as the scorer alone` : `scorer alone: ${unaided}`}</small>
          </div>
        )}
        <div className="fl-bar-group">
          <div className="fl-menu-wrap">
            <button type="button" className="fl-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-haspopup="menu">
              <span className="fl-plus">+</span> Add rule
            </button>
            {menu && (
              <div className="fl-menu" role="menu">
                <div className="fl-menu-h">New rule</div>
                {RULE_KINDS.map((k) => (
                  <button key={k} type="button" role="menuitem" onClick={() => addRule(k, "", "", undefined, undefined, undefined, k === "mailbox" ? "boost" : "always")}>
                    <b>{KIND_LABEL[k]} rule</b><span>{KIND_HELP[k]}</span>
                  </button>
                ))}
                {freeSuggestions.length > 0 && (
                  <>
                    <div className="fl-menu-h">Suggested from corrections</div>
                    {freeSuggestions.map((s) => (
                      <button key={s.value} type="button" role="menuitem" onClick={() => addRule("domain", s.value, s.queue, undefined, "suggested", s.evidence)}
                        title={s.sampleSubjects.join(" · ")}>
                        <b>{s.value} → {s.queue}</b><span>People moved this domain here {s.evidence} times.</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          {props.waiting === 0 && (
            <form action={resetDemoInbox}>
              <button type="submit" className="fl-btn" title="Puts the six demo emails from the seed back in support@">Reset demo inbox</button>
            </form>
          )}
          <form action={routeInbox}>
            <input type="hidden" name="mode" value="rules" />
            <button type="submit" className="fl-btn primary" disabled={props.waiting === 0} title="Route everything in support@: rules first, then the scorer">
              ▷ Run · {props.waiting}
            </button>
          </form>
        </div>
      </div>

      {error && <p className="fl-error" role="alert">{error} <button type="button" onClick={() => setError(null)}>dismiss</button></p>}

      <div className="fl-zoom">
        <button type="button" onClick={() => zoomBy(1.15)} aria-label="Zoom in">+</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => zoomBy(1 / 1.15)} aria-label="Zoom out">−</button>
        <button type="button" onClick={resetView} className="fl-fit" title="Reset the layout">Reset layout</button>
      </div>

      {/* ------------------------------------------------ canvas */}
      <div className="fl-canvas" onPointerDown={downCanvas} style={{ backgroundPosition: `${pan.x}px ${pan.y}px`, backgroundSize: `${24 * zoom}px ${24 * zoom}px` }}>
        <div className="fl-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, width: extent.w, height: extent.h }}>
          <svg className="fl-wires" width={extent.w} height={extent.h} aria-hidden="true">
            {wires.map((w) => <path key={w.key} d={w.d} className={`${w.hot ? "hot" : ""}${w.warn ? " warn" : ""}`} />)}
            {tempWire && <path d={tempWire} className="temp" />}
            {wires.filter((w) => w.count).map((w) => (
              <g key={`${w.key}:n`} className={`fl-count${w.warn ? " warn" : ""}`} transform={`translate(${w.mid.x}, ${w.mid.y})`}>
                <rect x="-11" y="-9" width="22" height="18" rx="9" />
                <text textAnchor="middle" dominantBaseline="central">{w.count}</text>
              </g>
            ))}
          </svg>

          {/* inbox */}
          <Node id={nid.inbox} tone="inbox" pos={at(nid.inbox)} onDown={downNode(nid.inbox)}
            kind="Trigger" title="support@ inbox" help={props.sampleIsInbox ? `${n} emails waiting. Each shows the path it would take now. Drag a chip onto the canvas, or onto a queue, to make a rule from it.` : "Empty. The list below is the most recent routed cases, so rules can be checked against where they actually went."}>
            <ul className="fl-mail" onWheel={(e) => e.stopPropagation()}>
              {props.sample.map((c) => {
                const d = preview.byCase[c.id];
                const g = c.guess;
                const toTeam = !!d?.queue && d.queue !== NEEDS_REVIEW;
                return (
                  <li key={c.id} className={d?.rule ? "hit" : undefined}>
                    <div className="fl-mail-s">{c.subject}</div>
                    <div className="fl-mail-f">
                      <span className="fl-chip" draggable onDragStart={chipStart("sender", c.fromEmail)} title="Drag to make a sender rule">@ {c.fromEmail}</span>
                      {isGenericMailbox(c.fromEmail) && (
                        <span className="fl-chip" draggable onDragStart={chipStart("mailbox", localPartOf(c.fromEmail))} title="Drag to make a mailbox rule: this mailbox name at any company">✉ {localPartOf(c.fromEmail)}@</span>
                      )}
                      <span className="fl-chip" draggable onDragStart={chipStart("domain", domainOf(c.fromEmail))} title="Drag to make a domain rule">◎ {domainOf(c.fromEmail)}</span>
                    </div>
                    <div className="fl-mail-to">
                      {d?.via === "rule" && d.rule ? (
                        <><b>→ {d.queue}</b> by {KIND_LABEL[d.rule.kind].toLowerCase()} rule</>
                      ) : d?.via === "boost" && d.rule && g ? (
                        <><b className={toTeam ? undefined : "rev"}>→ {d.queue}</b> scorer {g.confidence}% → {d.confidence}% with {KIND_LABEL[d.rule.kind].toLowerCase()} rule{toTeam ? "" : `, still under ${g.bar}%`}</>
                      ) : g ? (
                        <>
                          <b className={toTeam ? undefined : "rev"}>→ {d?.queue ?? NEEDS_REVIEW}</b>
                          {toTeam ? <>scorer {g.confidence}%</> : <>scorer unsure: {g.predictedQueue} {g.confidence}%</>}
                          {d?.rule && <span className="fl-tag warn" title={`The rule vouches for ${d.rule.queue}; the scorer read it as ${g.predictedQueue}.`}>rule skipped</span>}
                        </>
                      ) : (
                        <span className="muted">→ scorer decides</span>
                      )}
                      {!props.sampleIsInbox && c.actualQueue && d?.queue && (
                        <span className={`fl-tag ${d.queue === c.actualQueue ? "ok" : "warn"}`}>{d.queue === c.actualQueue ? "same as before" : `was ${c.actualQueue}`}</span>
                      )}
                    </div>
                  </li>
                );
              })}
              {n === 0 && <li className="muted">Nothing here yet.</li>}
            </ul>
            <Port spec={PORTS.inboxOut} label="emails" list />
          </Node>

          {/* rules */}
          {chain.map((r, i) => {
            const touched = preview.byRule[r.id] ?? 0;
            const lifted = preview.liftedByRule[r.id] ?? 0;
            const complete = !!normaliseRuleValue(r.kind, r.value) && !!r.queue;
            const h = history[hkey(r)];
            const warn = conflictsWithHistory(h, r.queue);
            const boost = isBoost(r);
            return (
              <Node key={r.id} id={r.id} tone="rule" pos={at(r.id)} onDown={downNode(r.id)} dim={r.draft} warn={warn}
                kind={`Rule #${i + 1}${r.origin === "suggested" ? " · suggested" : ""}`} title={`${KIND_LABEL[r.kind]} rule`} help={KIND_HELP[r.kind]}
                onRemove={() => remove(r.id)}>
                <Port spec={PORTS.in} label="cases" />
                <label className="fl-field">
                  <span>Kind</span>
                  <select value={r.kind} onChange={(e) => commit(r.id, { kind: e.target.value })}>
                    {RULE_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </label>
                <label className="fl-field">
                  <span>{r.kind === "keyword" ? "Phrase" : r.kind === "domain" ? "Domain" : r.kind === "mailbox" ? "Mailbox name" : "Address"}</span>
                  <input
                    defaultValue={r.value}
                    key={`${r.id}:${r.saved?.value ?? ""}`}
                    placeholder={KIND_PLACEHOLDER[r.kind]}
                    onBlur={(e) => { if (e.target.value !== r.value) commit(r.id, { value: e.target.value }); }}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                </label>
                <label className="fl-field">
                  <span>{boost ? "Vouches for" : "Route to"}</span>
                  <select value={r.queue} onChange={(e) => commit(r.id, { queue: e.target.value })}>
                    <option value="">— wire to a queue —</option>
                    {TARGETS.filter((q) => !(boost && q === NEEDS_REVIEW)).map((q) => <option key={q} value={q}>{q === NEEDS_REVIEW ? "Needs review (always a person)" : q}</option>)}
                  </select>
                </label>
                <label className="fl-field">
                  <span>Then</span>
                  <select value={r.mode} onChange={(e) => commit(r.id, { mode: e.target.value })}>
                    {RULE_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                  </select>
                </label>
                <div className="fl-status">
                  {r.draft ? (complete ? "Saving…" : "Unsaved until it has a value and a queue.")
                    : touched === 0 ? "Matches nothing in the current list."
                    : boost ? <><b>Matches {touched} of {n}</b>{lifted > 0 ? <> · lifts {lifted} over the {DEFAULT_THRESHOLD}% bar</> : " · none needed the lift"}</>
                    : <b>Takes {touched} of {n}</b>}
                </div>
                {h && complete && (
                  <div className={`fl-hist${warn ? " bad" : ""}`}>
                    {h.total === 0 ? "No past mail matches this yet."
                      : <>Past mail: {h.total} case{h.total === 1 ? "" : "s"}{h.top && <>, {h.top.n} went to <b>{h.top.queue}</b></>}.</>}
                    {warn && <span className="fl-tag bad">conflicts with history</span>}
                  </div>
                )}
                <Port spec={PORTS.match} label={boost ? "vouch" : "match"} hot={touched > 0} onPointerDown={downPort(r.id)} grab />
                <Port spec={PORTS.nomatch} label={boost ? "everything" : "no match"} />
              </Node>
            );
          })}

          {/* scorer */}
          <Node id={nid.scorer} tone="scorer" pos={at(nid.scorer)} onDown={downNode(nid.scorer)}
            kind="Fallback" title="Department scorer" help={`Reads the email against each team's remit and the sender's products. ${DEFAULT_THRESHOLD}% or more goes to the team; below it, to Needs review.`}>
            <Port spec={PORTS.in} label="cases" />
            <div className="fl-status">
              {reachScorer === 0 ? "Every email in the list is taken by a rule."
                : <><b>{reachScorer} of {n} reach the scorer</b> · {reachScorer - (scorerTo[NEEDS_REVIEW] ?? 0) - (preview.undecided)} to a team · {scorerTo[NEEDS_REVIEW] ?? 0} to Needs review</>}
            </div>
            <Port spec={PORTS.scorerHit} label={`${DEFAULT_THRESHOLD}% or more`} hot={Object.entries(scorerTo).some(([q, c]) => q !== NEEDS_REVIEW && c > 0)} />
            <Port spec={PORTS.scorerReview} label={`below ${DEFAULT_THRESHOLD}%`} hot={(scorerTo[NEEDS_REVIEW] ?? 0) > 0} />
          </Node>

          {/* queues */}
          {TARGETS.map((q) => {
            const team = TEAM_BY_QUEUE.get(q);
            const isReview = q === NEEDS_REVIEW;
            const mine = queueRules(q);
            const take = taken(q);
            return (
              <Node key={q} id={nid.queue(q)} tone={isReview ? "review" : "queue"} pos={at(nid.queue(q))} onDown={downNode(nid.queue(q))}
                kind={isReview ? "Always a person" : "Queue"} title={q} help={isReview ? "Triaged by a human before anyone owns it. Every email here is still waiting." : team?.description ?? ""}
                queue={q} hot={hoverQueue === q}>
                <Port spec={PORTS.queueIn} label="cases" />
                <div className="fl-status">
                  {take > 0 && <b>Would take {take}</b>}
                  {take > 0 && mine.length > 0 && " · "}
                  {mine.length > 0 && <>{mine.length} rule{mine.length === 1 ? "" : "s"} wired here</>}
                  {take === 0 && mine.length === 0 && <span className="muted">{isReview ? "Nothing waits for a person." : "No rules wired here. Drop a chip, or drag a “match” port onto this card."}</span>}
                </div>
              </Node>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Node(props: {
  id: string;
  tone: "inbox" | "rule" | "scorer" | "queue" | "review";
  pos: Pos;
  kind: string;
  title: string;
  help: string;
  children: React.ReactNode;
  onDown: (e: ReactPointerEvent) => void;
  onRemove?: () => void;
  queue?: string;
  hot?: boolean;
  dim?: boolean;
  warn?: boolean;
}) {
  return (
    <section
      data-node={props.id}
      data-queue={props.queue}
      className={`fl-node ${props.tone}${props.hot ? " hot" : ""}${props.dim ? " dim" : ""}${props.warn ? " warn" : ""}`}
      style={{ transform: `translate(${props.pos.x}px, ${props.pos.y}px)` }}
      onPointerDown={props.onDown}
      aria-label={`${props.kind}: ${props.title}`}
    >
      <header className="fl-head">
        <span className="fl-icon" aria-hidden="true">{ICON[props.tone]}</span>
        <span className="fl-head-text">
          <span className="fl-kind">{props.kind}</span>
          <span className="fl-name">{props.title}</span>
        </span>
        {props.onRemove && <button type="button" className="fl-x" onClick={props.onRemove} aria-label={`Delete ${props.title}`}>×</button>}
        <p className="fl-help">{props.help}</p>
      </header>
      <div className="fl-body">{props.children}</div>
    </section>
  );
}

function Port(props: { spec: PortSpec; label: string; hot?: boolean; list?: boolean; grab?: boolean; onPointerDown?: (e: ReactPointerEvent) => void }) {
  const { side, fx, py, fromBottom } = props.spec;
  const style: React.CSSProperties =
    side === "top" || side === "bottom" ? { left: `${(fx ?? 0.5) * 100}%` }
    : fromBottom != null ? { bottom: fromBottom }
    : { top: py ?? "50%" };
  return (
    <div className={`fl-port ${side}${props.hot ? " hot" : ""}${props.grab ? " grab" : ""}`} style={style}
      onPointerDown={props.onPointerDown} title={props.grab ? "Drag onto a queue card to wire this rule" : undefined}>
      <span className="fl-port-dot" />
      <span className="fl-port-label">{props.label}</span>
      {props.list && <span className="fl-port-type">List</span>}
    </div>
  );
}

const ICON: Record<string, React.ReactNode> = {
  inbox: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 7l9 6 9-6M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /></svg>,
  rule: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 6h16M4 12h10M4 18h6" /><circle cx="18" cy="16" r="3" /></svg>,
  scorer: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>,
  queue: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 5h18v10H3zM3 15l3 4h12l3-4" /></svg>,
  review: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>,
};
