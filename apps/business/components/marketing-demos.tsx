"use client";

import { useMarketingLocale } from "./marketing-locale";

import { useState } from "react";
import { Check, Coffee, Gift, Plus, RotateCcw } from "lucide-react";
import styles from "./marketing-home.module.css";
import { GuestRewardCelebration } from "./guest-reward-celebration";

export function ProgramExample() {
  const { t, locale } = useMarketingLocale();
const examples = [
  { name: t("Кофейня"), brand: t("Кофейня «Тёплый двор»"), reward: t("Кофе в подарок"), target: 6, note: t("Для частых небольших покупок. Выберите напиток и понятное число визитов до него.") },
  { name: t("Пекарня"), brand: t("Пекарня «У дома»"), reward: t("Выпечка в подарок"), target: 8, note: t("Повод заглянуть за свежей выпечкой. Заранее определите, какие покупки участвуют в программе.") },
  { name: t("Салон"), brand: t("Студия «Линия»"), reward: t("Уход в подарок"), target: 6, note: t("Для регулярных услуг. Учитывайте реальный интервал между записями и стоимость подарка.") },
  { name: t("Автомойка"), brand: t("Автомойка «Чисто»"), reward: t("Дополнительный уход"), target: 5, note: t("Награда за повторные визиты. Укажите конкретную услугу, чтобы условия были одинаково понятны гостю и сотруднику.") },
];

  const [industry, setIndustry] = useState(0);
  const [customReward, setReward] = useState<string | null>(null);
  const reward = customReward ?? examples[industry].reward;
  const [targetInput, setTargetInput] = useState("6");
  const [visits, setVisits] = useState(4);
  const [celebration, setCelebration] = useState(0);
  const targetNumber = Number(targetInput);
  const targetValid = targetInput !== "" && Number.isInteger(targetNumber) && targetNumber >= 2 && targetNumber <= 12;
  const target = targetValid ? targetNumber : examples[industry].target;
  const progress = Math.min(visits, target);
  const complete = progress === target;

  function selectIndustry(index: number) {
    setIndustry(index);
    setReward(null);
    setTargetInput(String(examples[index].target));
    setVisits(4);
  }

  return <section id="examples" className={`${styles.section} ${styles.exampleSection}`} aria-labelledby="examples-title">
    <GuestRewardCelebration account="program-example" milestone={celebration > 0 && complete && targetValid ? String(celebration) : null} active persist={false} title={t("Цель достигнута!")} detail={t("Награда доступна в примере")} />
    <div className={styles.container}>
      <div className={styles.sectionIntro}>
        <span className={styles.kicker}>{t("ПРИМЕР ДЛЯ ВАШЕГО ЗАВЕДЕНИЯ")}</span>
        <h2 id="examples-title">{t("Одна понятная награда. Свои условия.")}</h2>
        <p>{t("Кофе, выпечка или дополнительная услуга: программу стоит начинать с того, за чем ваши гости уже возвращаются.")}</p>
      </div>
      <div className={styles.industryChoices} role="group" aria-label={t("Тип заведения")}>
        {examples.map((example, index) => <button key={example.name} type="button" aria-pressed={industry === index} onClick={() => selectIndustry(index)}>{example.name}</button>)}
      </div>
      <div className={styles.exampleGrid}>
        <div className={styles.exampleControls}>
          <h3>{examples[industry].brand}</h3>
          <p>{examples[industry].note}</p>
          <label htmlFor="example-reward">{t("Название подарка")}</label>
          <input id="example-reward" value={reward} maxLength={70} onChange={event => setReward(event.target.value)} />
          <label htmlFor="example-target">{t("Визитов до награды")}</label>
          <input id="example-target" type="number" min={2} max={12} step={1} value={targetInput} aria-invalid={!targetValid} aria-describedby={!targetValid ? "example-target-error" : undefined} onChange={event => setTargetInput(event.target.value)} />
          {!targetValid && <p id="example-target-error">{t("В примере укажите целое число от 2 до 12.")}</p>}
          <p className={styles.exampleDisclaimer}>{t("Образец программы. Не создаёт карту и не начисляет реальные бонусы.")}</p>
        </div>
        <div className={styles.sampleCard}>
          <div className={styles.sampleBrand}><Coffee aria-hidden="true" /><span>{examples[industry].brand}<small>{t("ПРИМЕР КАРТЫ Tappix")}</small></span></div>
          <div className={styles.sampleReward}><Gift aria-hidden="true" /><strong>{reward.trim() || t("Ваша награда")}</strong></div>
          <div className={styles.stamps} aria-hidden="true">{Array.from({ length: target }, (_, index) => <span className={index < progress ? styles.stampFilled : ""} key={index}>{index < progress ? <Check size={21} /> : index + 1}</span>)}</div>
          <p role="status" aria-live="polite" className={styles.sampleProgress}>{complete ? t("Награда доступна в примере") : locale === "kk" ? `${target} келудің ${progress} орындалды` : `${progress} из ${target} посещений`}</p>
          <div className={styles.sampleActions}>
            <button type="button" disabled={complete || !targetValid} onClick={() => { setVisits(progress + 1); if (progress + 1 === target) setCelebration(value => value + 1); }}><Plus size={19} aria-hidden="true" />{t("Добавить пробный визит")}</button>
            <button type="button" aria-label={t("Сбросить пример")} title={t("Сбросить пример")} onClick={() => selectIndustry(industry)}><RotateCcw size={20} aria-hidden="true" /></button>
          </div>
        </div>
      </div>
    </div>
  </section>;
}

export function PilotBudget({ monthlyPrice }: { monthlyPrice: number }) {
  const { t, locale } = useMarketingLocale();
  const [contribution, setContribution] = useState("600");
  const [rewardBudget, setRewardBudget] = useState("10000");
  const margin = Number(contribution);
  const gifts = Number(rewardBudget);
  const validMargin = contribution.trim() !== "" && Number.isFinite(margin) && margin >= 0.01 && margin <= 10000000;
  const validGifts = rewardBudget.trim() !== "" && Number.isFinite(gifts) && gifts >= 0 && gifts <= 100000000;
  const valid = validMargin && validGifts;
  const visits = valid ? Math.ceil((monthlyPrice + gifts) / margin) : null;
  const visitWord = visits !== null ? ({ one: t("визит"), few: t("визита"), many: t("визитов"), other: t("визита") } as Record<string, string>)[new Intl.PluralRules("ru-RU").select(visits)] : "";
  const numberLocale = locale === "kk" ? "kk-KZ" : "ru-RU";
  const money = (amount: number) => `${amount.toLocaleString(numberLocale)} ₸`;
  return <section id="budget" className={`${styles.section} ${styles.budgetSection}`} aria-labelledby="budget-title">
    <div className={`${styles.container} ${styles.budgetGrid}`}>
      <div className={styles.budgetCopy}>
        <span className={styles.kicker}>{t("ПРОСТОЙ РАСЧЁТ")}</span>
        <h2 id="budget-title">{t("Сколько визитов покроют расходы?")}</h2>
        <p>{t("Подписка и подарки стоят денег. Посчитайте, сколько дополнительных покупок нужно, чтобы покрыть эту сумму.")}</p>
        <p className={styles.budgetCaveat}>{t("Это не обещание новых визитов, а ориентир для вашего бюджета.")}</p>
      </div>
      <div className={styles.budgetTool}>
        <label htmlFor="budget-contribution">{t("Сколько остаётся с визита, ₸")}</label>
        <input id="budget-contribution" type="number" min="0.01" max="10000000" step="0.01" inputMode="decimal" value={contribution} aria-invalid={!validMargin} aria-describedby="budget-contribution-help" onChange={event => setContribution(event.target.value)} />
        <p id="budget-contribution-help" className={styles.budgetHelp}>{t("Например: чек 1 500 ₸ − затраты 900 ₸ = 600 ₸.")}</p>
        <label htmlFor="budget-rewards">{t("Бюджет наград в месяц, ₸")}</label>
        <input id="budget-rewards" type="number" min="0" max="100000000" step="0.01" inputMode="decimal" value={rewardBudget} aria-invalid={!validGifts} aria-describedby="budget-rewards-help" onChange={event => setRewardBudget(event.target.value)} />
        <p id="budget-rewards-help" className={styles.budgetHelp}>{t("Себестоимость всех подарков, а не их цена в меню.")}</p>
        <dl><div><dt>{t("Подписка Tappix, от")}</dt><dd>{money(monthlyPrice)}{t("/ мес.")}</dd></div><div><dt>{t("Вместе с наградами")}</dt><dd>{validGifts ? money(monthlyPrice + gifts) : "—"}{t("/ мес.")}</dd></div></dl>
        <div role="status" aria-live="polite" aria-atomic="true" className={styles.budgetResult}>{visits !== null ? <>
          <span>{t("Чтобы покрыть эту сумму, нужно")}</span>
          <div className={styles.budgetNumber}><strong className={visits >= 1000000 ? styles.budgetLargeNumber : undefined}>{visits.toLocaleString("ru-RU")}</strong>{" "}<span>{visitWord}</span></div>
          <span>{t("дополнительно за месяц")}</span>
        </> : <span>{!validMargin ? t("Укажите сумму больше нуля, не более 10 000 000 ₸.") : t("Укажите бюджет от 0 до 100 000 000 ₸.")}</span>}</div>
        <details className={styles.budgetDetails}><summary>{t("Как считаем")}</summary>
          {valid && <p>{money(monthlyPrice + gifts)} ÷ {money(margin)} = {visits?.toLocaleString("ru-RU")} {visitWord}{t(". Округляем вверх.")}</p>}
          <p>{t("Считаем только дополнительные оплаченные визиты. Подписка взята по минимальной цене. Доставка сообщений и другие расходы, если они есть, в расчёт не включены.")}</p>
        </details>
      </div>
    </div>
  </section>;
}
