import styles from "./loading-placeholder.module.css";

export function LoadingPlaceholder({ label, cards = false }: { label: string; cards?: boolean }) {
  return <div className={cards ? styles.cards : styles.rows} role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: cards ? 3 : 5 }, (_, index) => <span key={index} aria-hidden="true" />)}
  </div>;
}
