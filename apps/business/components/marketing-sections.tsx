import { useMarketingLocale } from "./marketing-locale";
import { ArrowUpRight, BarChart3, ChevronDown, ClipboardCheck, ImageIcon, QrCode, Send, ShieldCheck, Smartphone } from "lucide-react";
import styles from "./marketing-home.module.css";

export { IndustryExamples } from "./marketing-industries";

export function MarketingBenefits() {
  const { t } = useMarketingLocale();
const features = [
  { icon: ImageIcon, title: t("Карта с вашим характером"), text: t("Фото, логотип, цвета и название награды. Гость видит ваше заведение, а не безымянную бонусную карточку.") },
  { icon: ClipboardCheck, title: t("Действия, а не догадки"), text: t("Сотрудник находит клиента и подтверждает визит, начисление или выдачу. Операции остаются в истории.") },
  { icon: BarChart3, title: t("Цифры по выбранному периоду"), text: t("Посещения, новые и вернувшиеся клиенты, награды. У владельца есть данные для оценки программы.") },
  { icon: QrCode, title: t("Точка входа у стойки"), text: t("Ссылка регистрации в QR или NFC-метке. Для старта достаточно QR; метка и её покупка необязательны.") },
  { icon: Send, title: t("Связь с согласия гостя"), text: t("Telegram или email при подключённом канале доставки. Согласие на рекламу отделено от доступа к карте.") },
  { icon: ShieldCheck, title: t("Разные роли в команде"), text: t("Владелец настраивает программу, сотрудник работает с гостями. Доступ к действиям определяется правами.") },
];

  return <section id="features" className={`${styles.section} ${styles.featuresSection}`} aria-labelledby="features-title">
    <div className={styles.container}>
      <div className={styles.sectionIntro}><span className={styles.kicker}>{t("ВНУТРИ Tappix")}</span><h2 id="features-title">{t("От оформления карты до истории визитов")}</h2><p>{t("Гость, сотрудник и владелец работают с одной программой, каждый в своём интерфейсе.")}</p></div>
      <div className={styles.featureGrid}>{features.map(({ icon: Icon, title, text }) => <article key={title}><Icon aria-hidden="true" /><h3>{title}</h3><p>{text}</p></article>)}</div>
    </div>
  </section>;
}

export function GuestAccess() {
  const { t } = useMarketingLocale();
  return <section id="access" className={`${styles.section} ${styles.accessSection}`} aria-labelledby="access-title">
    <div className={`${styles.container} ${styles.accessGrid}`}>
      <div><Smartphone size={32} aria-hidden="true" /><span className={styles.kicker}>{t("БЕЗ ОБЯЗАТЕЛЬНОГО ПРИЛОЖЕНИЯ")}</span><h2 id="access-title">{t("Карта в браузере. Telegram по желанию.")}</h2><p>{t("Регистрация не требует Telegram или email. Чтобы не потерять доступ после смены телефона, гостю стоит заранее подключить один из способов восстановления.")}</p></div>
      <ol className={styles.accessSteps}>
        <li><span>01</span><div><h3>{t("На том же телефоне")}</h3><p>{t("Действующая сессия открывает карту повторно. Добавление на главный экран зависит от браузера телефона.")}</p></div></li>
        <li><span>02</span><div><h3>{t("Telegram или подтверждённый email")}</h3><p>{t("Добровольное подключение из своей карты. Доступность канала зависит от настройки доставки.")}</p></div></li>
        <li><span>03</span><div><h3>{t("Если доступа больше нет")}</h3><p>{t("Обращение в заведение с проверкой владельца карты. Знания номера телефона недостаточно для переноса бонусов.")}</p></div></li>
      </ol>
    </div>
  </section>;
}

export function MarketingGuides() {
  const { t } = useMarketingLocale();
const guides = [
  { title: t("Как выбрать первую награду"), tag: t("ПРОГРАММА"), intro: t("Подарок должен быть понятен гостю и посилен заведению."), steps: [t("Выберите одну конкретную позицию или услугу. Укажите ограничения: объём, состав или условия получения."), t("Посчитайте себестоимость, а не цену в меню. Сравните бюджет подарков с тем, что остаётся от обычных визитов."), t("Учитывайте частоту посещений. Долгая программа с редкими визитами может казаться недостижимой."), t("Согласуйте правила с сотрудниками до размещения QR. Не обещайте результат, который ещё не измеряли.")] },
  { title: t("Как подготовить сотрудника"), tag: t("КАССА"), intro: t("Один пробный путь до приглашения первого гостя."), steps: [t("Проверьте вход сотрудника и права на нужную точку. Владелец не должен делиться своим паролем."), t("Создайте тестовую карту по QR заведения, найдите её сканером или коротким кодом."), t("Подтвердите пробную операцию и проверьте изменение прогресса и запись в истории."), t("Разберите ситуацию без камеры или сети. При ошибке не повторяйте начисление вслепую: сначала проверьте историю.")] },
  { title: t("Что смотреть после запуска"), tag: t("РЕЗУЛЬТАТ"), intro: t("Регистрации полезны, но не заменяют повторные визиты."), steps: [t("Зафиксируйте даты пилота, правила программы и бюджет. Сравнивайте сопоставимые периоды."), t("Проверьте, сколько карт получено и сколько гостей действительно воспользовались ими у сотрудника."), t("Посмотрите повторные визиты и выданные награды. Отдельно учитывайте себестоимость подарков."), t("Обсудите результат с командой. Сезонность и другие акции тоже влияют на посещения; рост сам по себе не доказывает эффект программы.")] },
];

  return <section id="guides" className={`${styles.section} ${styles.guidesSection}`} aria-labelledby="guides-title">
    <div className={styles.container}>
      <div className={styles.sectionIntro}><span className={styles.kicker}>{t("ПАМЯТКИ ДЛЯ ВЛАДЕЛЬЦА")}</span><h2 id="guides-title">{t("Хороший запуск начинается с простых решений")}</h2></div>
      <div className={styles.guideGrid}>{guides.map(guide => <details key={guide.title}><summary><span className={styles.kicker}>{guide.tag}</span><h3>{guide.title}</h3><span className={styles.guideIntro}>{guide.intro}</span><span className={styles.guideRead}>{t("Читать памятку")}<ChevronDown size={18} aria-hidden="true" /></span></summary><ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol></details>)}</div>
      <a className={styles.inlineLink} href="#pilot">{t("Перейти к плану пилота")}<ArrowUpRight size={18} aria-hidden="true" /></a>
    </div>
  </section>;
}
