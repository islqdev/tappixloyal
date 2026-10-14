"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Gift } from "lucide-react";
import styles from "./guest-reward-celebration.module.css";

type Milestone = { mode: string; target: number; visits: number; progress: number; eligible: boolean; reward: string };
export function guestMilestone(value: Milestone): string | null {
  if (value.mode !== "stamps" || !value.eligible || !value.reward.trim()
    || !Number.isSafeInteger(value.target) || value.target < 2
    || !Number.isSafeInteger(value.visits) || value.visits < value.target
    || value.visits % value.target !== 0 || value.progress !== value.target) return null;
  return `${value.target}:${value.visits / value.target}`;
}

// Storage can be unavailable; still avoid replays within the current page.
const seenInMemory = new Map<string, string>();
const colors = ["#f3ce75", "#8675ee", "#86d6ad", "#ed8da7", "#6cb9eb"];
export function GuestRewardCelebration({ account, milestone, active, persist = true, title = "Цель достигнута!", detail = "Покажите карту сотруднику" }: {
  account: string; milestone: string | null; active: boolean; persist?: boolean; title?: string; detail?: string;
}) {
  const [celebrating, setCelebrating] = useState(false);
  const seenLocally = useRef<string | null>(null);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media?.matches ?? false);
    update();media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!active || !milestone) return;
    const key = `tappix:guest-celebration:${account}`;
    const localClaim = `${account}:${milestone}`;
    let seen = persist ? seenInMemory.get(key) : seenLocally.current === localClaim ? milestone : null;
    if (persist) {
      try { seen = localStorage.getItem(key) || seen; } catch { /* Page memory remains available. */ }
    }
    if (seen === milestone) return;
    // Defer the claim so React's development effect replay cannot consume it.
    let finish: ReturnType<typeof setTimeout>;
    const start = setTimeout(() => {
      seenLocally.current = localClaim;
      if (persist) {
        seenInMemory.set(key, milestone);
        try { localStorage.setItem(key, milestone); } catch { /* Decoration is not account data. */ }
      }
      setCelebrating(true);
      finish = setTimeout(() => setCelebrating(false), 3800);
    }, 180);
    return () => { clearTimeout(start);clearTimeout(finish);setCelebrating(false); };
  }, [account, milestone, active, persist]);
  if (!active || !celebrating) return null;
  return <>
    {!reduced && createPortal(<div className={styles.confetti} aria-hidden="true" data-testid="guest-confetti">
      {Array.from({length:54},(_,i)=><i key={i} style={{
        "--x": `${(i * 37 + 7) % 100}%`, "--drift": `${((i * 53) % 160) - 80}px`,
        "--delay": `${(i % 9) * 65}ms`, "--turn": `${i % 2 ? 540 : -420}deg`,
        backgroundColor: colors[i % colors.length],
      } as CSSProperties}/>)}
    </div>, document.body)}
    <div className={styles.notice} role="status"><Gift aria-hidden="true"/><span><strong>{title}</strong><small>{detail}</small></span></div>
  </>;
}
