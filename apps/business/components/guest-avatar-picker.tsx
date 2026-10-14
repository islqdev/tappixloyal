"use client";

import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import styles from "./guest-avatar-picker.module.css";

const avatars = [
  { id: "m1", label: "Мужской аватар 1", bg: "#d9e7fc", skin: "#d69b74", hair: "#26232c", shirt: "#4e60a4", cut: 0 },
  { id: "m2", label: "Мужской аватар 2", bg: "#dcefe7", skin: "#f1c2a0", hair: "#734a31", shirt: "#387963", cut: 1 },
  { id: "m3", label: "Мужской аватар 3", bg: "#e8e1fa", skin: "#af7754", hair: "#252327", shirt: "#74619d", cut: 2 },
  { id: "m4", label: "Мужской аватар 4", bg: "#ffead4", skin: "#e8b08b", hair: "#422c24", shirt: "#af6041", cut: 3 },
  { id: "f1", label: "Женский аватар 1", bg: "#f6dfe8", skin: "#e7af8b", hair: "#302831", shirt: "#ae527c", cut: 4 },
  { id: "f2", label: "Женский аватар 2", bg: "#e4e2fa", skin: "#f2c3a4", hair: "#734a31", shirt: "#7162b0", cut: 5 },
  { id: "f3", label: "Женский аватар 3", bg: "#dbedea", skin: "#ad7756", hair: "#27272e", shirt: "#398b83", cut: 6 },
  { id: "f4", label: "Женский аватар 4", bg: "#f8eccf", skin: "#efbc94", hair: "#bd8046", shirt: "#786393", cut: 7 },
] as const;

// Original vector portraits: fixed presets, never user-supplied image URLs.
function Portrait({ avatar }: { avatar: typeof avatars[number] }) {
  const fringes = [
    "M24 39V30Q24 15 40 15Q57 15 57 34L53 39L51 28Q38 34 27 28Z",
    "M24 39Q18 23 30 19Q43 11 56 23L55 39L51 28Q43 32 29 26L28 39Z",
    "M23 37L23 27Q24 17 40 17Q56 17 57 29L55 39L51 27L28 27L27 39Z",
    "M24 40Q18 23 31 18Q44 9 58 24L53 40L50 27Q34 22 28 34Z",
    "M22 42V28Q22 13 40 13Q59 13 59 32L55 43L51 28Q32 22 27 39Z",
    "M22 42V29Q22 14 40 14Q57 14 58 33L53 43L51 26Q40 33 27 31L27 44Z",
    "M22 42Q17 25 28 19Q40 10 54 20Q64 29 57 43L51 30Q42 25 30 29L28 43Z",
    "M23 42V30Q23 14 40 14Q57 14 58 31L54 42L50 29Q42 28 39 21Q35 30 28 32L27 42Z",
  ];
  return <svg viewBox="0 0 80 80" role="img" aria-label={avatar.label}>
    <rect width="80" height="80" rx="40" fill={avatar.bg} />
    {avatar.cut >= 4 && <path d="M20 59V32Q20 12 40 12Q61 12 61 33V61Z" fill={avatar.hair} />}
    {avatar.cut === 6 && <circle cx="41" cy="14" r="10" fill={avatar.hair} />}
    <path d="M10 80Q11 59 31 58H49Q69 59 70 80Z" fill={avatar.shirt} />
    <path d="M33 49V59Q40 68 47 59V49" fill={avatar.skin} />
    <ellipse cx="25" cy="39" rx="4" ry="6" fill={avatar.skin} />
    <ellipse cx="55" cy="39" rx="4" ry="6" fill={avatar.skin} />
    <rect x="25" y="22" width="30" height="35" rx="14" fill={avatar.skin} />
    <path d={fringes[avatar.cut]} fill={avatar.hair} />
    <g fill="#2a2529"><circle cx="33" cy="39" r="1.5" /><circle cx="47" cy="39" r="1.5" /></g>
    <path d="M39 40L38 45H41M35 49Q40 53 45 49" fill="none" stroke="#955842" strokeWidth="1.5" strokeLinecap="round" />
    {avatar.cut === 2 && <g stroke="#34313b" strokeWidth="1.5" fill="none"><rect x="27" y="35" width="11" height="9" rx="3" /><rect x="42" y="35" width="11" height="9" rx="3" /><path d="M38 38H42" /></g>}
    {avatar.cut === 3 && <path d="M28 47Q40 65 52 47L50 55Q40 65 30 55Z" fill={avatar.hair} />}
    {avatar.cut >= 4 && <g fill="#f3ce75"><circle cx="25" cy="46" r="2" /><circle cx="55" cy="46" r="2" /></g>}
  </svg>;
}

export function GuestAvatarPicker({ accountKey, initial }: { accountKey: string; initial: string }) {
  const storageKey = `tappix:guest-avatar:${accountKey}`;
  const [selected, setSelected] = useState("");
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const dialog = useDialogFocusTrap<HTMLDivElement>(open, () => setOpen(false));
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      setSelected(avatars.some(avatar => avatar.id === saved) ? saved! : "");
    } catch { setSelected(""); }
  }, [storageKey]);
  const current = avatars.find(avatar => avatar.id === selected);
  function choose(id: string) {
    setSelected(id);
    setNotice("");
    try { localStorage.setItem(storageKey, id); }
    catch { setNotice("Аватар выбран до закрытия страницы"); }
    setOpen(false);
  }
  return <>
    <button className={styles.trigger} type="button" aria-label="Выбрать аватар" title="Выбрать аватар" onClick={() => setOpen(true)}>
      {current ? <Portrait avatar={current} /> : <span>{initial}</span>}
    </button>
    {notice && <span role="status" className={styles.notice}>{notice}</span>}
    {open && <div className={styles.backdrop}>
      <div className={styles.dialog} ref={dialog} role="dialog" aria-modal="true" aria-labelledby="guest-avatar-title">
        <header><div><h2 id="guest-avatar-title">Выберите аватар</h2><p>На этом устройстве</p></div><button type="button" aria-label="Закрыть выбор аватара" onClick={() => setOpen(false)}><X aria-hidden="true" /></button></header>
        <div className={styles.grid}>
          {avatars.map(avatar => <button key={avatar.id} type="button" aria-label={avatar.label} aria-pressed={selected === avatar.id} onClick={() => choose(avatar.id)}>
            <Portrait avatar={avatar} />{selected === avatar.id && <span className={styles.selected}><Check size={14} aria-hidden="true" /></span>}
          </button>)}
        </div>
      </div>
    </div>}
  </>;
}
