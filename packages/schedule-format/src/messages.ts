import type { RuleVerification, WasteType } from '@abfall-radar/domain';
import { withSentencePeriod } from './format';
import type { Locale } from './locale';

/**
 * The copy every schedule surface shares, in each supported language.
 *
 * Exactly what the shared presentation renders — waste categories, the collection-day status, the
 * countdown, drop-off window wording, source details, and the language and appearance labels — so the
 * web application and the extension say the same thing in the same words, from one copy. Copy that
 * belongs to one application's own flows (its states, steps, actions and failures) stays with it.
 *
 * Typed rather than looked up by free-form key: a waste type without a name is a TypeScript error in
 * four languages at once. Nothing is assembled from fragments, and a count that varies is formatted by
 * `Intl` rather than by joining a number to a noun.
 *
 * What this file deliberately does **not** contain: provider names, service-area names, localities,
 * attribution, source titles, and the source link. Those are authored by the municipal operator and are
 * reproduced exactly as published, in every language.
 */
export interface ScheduleMessages {
  readonly languageName: string;
  readonly language: { readonly label: string };
  readonly appearance: {
    readonly label: string;
    readonly light: string;
    readonly dark: string;
    readonly system: string;
  };
  readonly provenance: {
    readonly heading: string;
    readonly openSource: string;
    readonly retrieved: string;
    readonly fresh: string;
    readonly stale: string;
    readonly shownPeriod: string;
    readonly publishedWasteTypes: string;
    readonly nextCollection: string;
    readonly details: string;
  };
  /**
   * The two bins the operator publishes no calendar for, calculated from its rules.
   *
   * Shared because both applications must say the same thing about them, and because the distinction
   * they carry — calculated from a rule, not retrieved from a calendar — is the one a person has to be
   * able to see wherever the collection appears.
   */
  readonly household: {
    readonly calculated: string;
    readonly profileQuestion: string;
    readonly both: string;
    readonly grey: string;
    readonly unsure: string;
    readonly completeProfile: string;
    readonly unsupportedProfile: string;
    readonly applicability: string;
    readonly saveFailed: string;
    readonly selectDay: string;
    readonly calculatedHint: string;
    readonly movedFrom: (date: string) => string;
    /**
     * The **automatic** check of the operator's published documents, by its result, stating when it ran.
     *
     * Result and instant in one sentence because neither means much alone: "checked on Tuesday" does not
     * say what was found, and "unchanged" does not say how long ago. Keyed by the verification state, so
     * a new state cannot be added without deciding what every surface says about it.
     *
     * Shared, and kept strictly apart from `announcementsReviewed` below, because the two are
     * established in completely different ways and can each be true of the other's opposite.
     */
    readonly sourceChecked: Record<RuleVerification, (instant: string) => string>;
    /**
     * The **manual** half: how far a person has read the operator's later announcements.
     *
     * Nothing automatic covers it. The operator publishes per-holiday notices that restate, and could in
     * principle amend, a row of the annual table; they are free prose, and no check here reads them. So
     * the wording names both facts — the date the reading reached, and that later notices are not
     * checked automatically — because the date alone reads like a second automatic check.
     */
    readonly announcementsReviewed: (date: string) => string;
  };
  readonly schedule: {
    readonly today: string;
    /**
     * The status of an all-day collection whose day has arrived.
     *
     * A calendar statement about the day, not a report on a vehicle: the source publishes the date and
     * no time, so nothing here may imply a start, a progress share, or a completion.
     */
    readonly inProgress: string;
  };
  /**
   * The countdown panel.
   *
   * `untilDayStarts` is the honest caption for a date-only collection: the source publishes no pickup
   * time, so what is being counted is the beginning of the collection day, not the collection.
   */
  readonly countdown: {
    readonly heading: string;
    readonly untilStart: string;
    readonly untilDayStarts: string;
    /** Said when the schedule holds nothing further — never a zero, a negative, or an invented date. */
    readonly noFurtherDates: string;
    /**
     * The same absence when the shown period is not everything that was asked for: some later days could
     * not be loaded or are not published yet, so "no further dates published" would be a claim about days
     * nobody has read. This says only what is known.
     */
    readonly noFurtherDatesShown: string;
    /** No `days` label: that one agrees with its number, so `dayUnitLabel` produces it from `Intl`. */
    readonly hours: string;
    readonly minutes: string;
  };
  /**
   * The connector words of a spoken drop-off window.
   *
   * Only the words are localized. The numbers, the offsets, and the zone identifier are composed from
   * `Intl` parts in a fixed order, so no locale can reorder a time into a different one.
   */
  readonly window: {
    readonly from: string;
    readonly to: string;
    readonly oClock: string;
    readonly timeZone: string;
  };
  readonly browse: Record<'more' | 'loaded' | 'loading' | 'retry' | 'failure' | 'end', string>;
  readonly waste: Record<WasteType, string>;
  /**
   * Requested days a schedule cannot present as complete, by why, each given the days as one formatted
   * period. `unreadable`: the official calendar for them could not be loaded. `notPublished`: the operator
   * publishes none yet. `notShown`: they were read, but follow days that were not, so they lie outside the
   * one window presented as complete. Impersonal on purpose: both surfaces share it, and they address the
   * reader differently.
   */
  readonly uncovered: Record<
    'unreadable' | 'invalid' | 'notPublished' | 'notShown',
    (period: string) => string
  >;
}

const de: ScheduleMessages = {
  browse: {
    more: 'Weitere Termine anzeigen',
    loaded: 'Weitere Termine geladen.',
    loading: 'Termine werden geladen …',
    retry: 'Erneut versuchen',
    failure: 'Weitere Termine konnten nicht geladen werden.',
    end: 'Ende des veröffentlichten Kalenders',
  },
  languageName: 'Deutsch',
  language: { label: 'Sprache' },
  appearance: { label: 'Darstellung', light: 'Hell', dark: 'Dunkel', system: 'System' },
  provenance: {
    heading: 'Quelle',
    openSource: 'Quelle öffnen',
    retrieved: 'Abgerufen',
    fresh: 'Aktuell',
    stale: 'Quelle meldet veraltete Daten',
    shownPeriod: 'Angezeigter Zeitraum',
    publishedWasteTypes: 'Veröffentlichte Abfallarten',
    nextCollection: 'Nächste Abfuhr',
    details: 'Quelle und Details',
  },
  household: {
    calculated: 'Berechnet',
    profileQuestion: 'Welche Tonnen stehen deinem Haushalt zur Verfügung?',
    both: 'Braune und graue Tonne',
    grey: 'Nur graue Tonne',
    unsure: 'Andere oder nicht sicher',
    completeProfile:
      'Bitte ergänze in den Einstellungen, welche Tonnen du hast. Bis dahin siehst du nur offizielle Termine.',
    unsupportedProfile:
      'Für diesen Fall können wir keine Termine berechnen. Offizielle Termine bleiben verfügbar. Bitte frag den Betrieb unter 0261 129-4545.',
    applicability: 'Die Berechnung gilt nur für Haushalte mit brauner und grauer Tonne.',
    saveFailed:
      'Speichern fehlgeschlagen. Die Berechnung ist für diesen Besuch aus. Bitte prüfe die Einstellung beim nächsten Öffnen.',
    selectDay: 'Abfuhrtag wählen',
    calculatedHint:
      'Aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag berechnet, nicht aus dem digitalen Kalender.',
    movedFrom: (date) => `Verlegt vom ${date}`,
    sourceChecked: {
      verified: (instant) =>
        `Automatische Quellprüfung am ${instant}: die veröffentlichten Unterlagen sind unverändert.`,
      unverified: (instant) =>
        `Automatische Quellprüfung am ${instant}: die veröffentlichten Unterlagen konnten nicht geprüft werden.`,
      changed: (instant) =>
        `Automatische Quellprüfung am ${instant}: die veröffentlichten Unterlagen haben sich geändert.`,
    },
    announcementsReviewed: (date) =>
      `Mitteilungen des Betriebs von Hand gelesen bis ${withSentencePeriod(date)} Spätere Mitteilungen werden nicht automatisch geprüft.`,
  },
  schedule: {
    today: 'Heute',
    inProgress: 'Abholung läuft',
  },
  countdown: {
    heading: 'Countdown',
    untilStart: 'bis zur Abholung',
    untilDayStarts: 'bis der Abfuhrtag beginnt',
    noFurtherDates: 'Keine weiteren Abfuhrtermine veröffentlicht',
    noFurtherDatesShown: 'Im angezeigten Zeitraum keine weiteren Abfuhrtermine',
    hours: 'Std.',
    minutes: 'Min.',
  },
  window: { from: 'Von', to: 'bis', oClock: 'Uhr', timeZone: 'Zeitzone' },
  waste: {
    residual: 'Restabfall',
    bio: 'Biotonne',
    paper: 'Altpapier',
    yellow_bag: 'Gelber Sack',
    green_waste: 'Grünschnitt',
    christmas_tree: 'Weihnachtsbaum',
    hazardous: 'Schadstoffe',
    small_electronics: 'Elektrokleinteile',
  },
  uncovered: {
    invalid: (period) =>
      `Die offiziellen Termine für ${period} konnten nicht bestätigt werden. Unklare oder widersprüchliche Angaben werden nicht angezeigt.`,
    unreadable: (period) =>
      `Die offiziellen Termine für ${period} konnten gerade nicht geladen werden. Für diese Zeit wird nichts angezeigt.`,
    notPublished: (period) =>
      `Für ${period} hat der Betrieb noch keine offiziellen Termine veröffentlicht.`,
    notShown: (period) =>
      `Die Termine für ${period} werden nicht angezeigt, weil die Termine davor unvollständig sind.`,
  },
};

const en: ScheduleMessages = {
  browse: {
    more: 'Show more collection dates',
    loaded: 'More dates loaded.',
    loading: 'Loading collection dates…',
    retry: 'Try again',
    failure: 'Could not load more dates.',
    end: 'End of the published calendar',
  },
  languageName: 'English',
  language: { label: 'Language' },
  appearance: { label: 'Appearance', light: 'Light', dark: 'Dark', system: 'System' },
  provenance: {
    heading: 'Source',
    openSource: 'Open source page',
    retrieved: 'Retrieved',
    fresh: 'Current',
    stale: 'Source reports stale data',
    shownPeriod: 'Period shown',
    publishedWasteTypes: 'Published waste types',
    nextCollection: 'Next collection',
    details: 'Source and details',
  },
  household: {
    calculated: 'Calculated',
    profileQuestion: 'Which bins does your household have?',
    both: 'Brown and grey bins',
    grey: 'Grey bin only',
    unsure: 'Other or not sure',
    completeProfile: 'Confirm your bins in settings. Until then, only official dates are shown.',
    unsupportedProfile:
      'We can’t calculate dates for this setup. Official dates are still available. Call the operator on 0261 129-4545.',
    applicability: 'Calculated dates apply only to homes with both brown and grey bins.',
    saveFailed:
      'Couldn’t save. Calculated dates are off for this visit. Check this setting next time you open the site.',
    selectDay: 'Choose a weekday',
    calculatedHint:
      'Calculated from the operator’s rules and your confirmed collection weekday, not from the digital calendar.',
    movedFrom: (date) => `Moved from ${date}`,
    sourceChecked: {
      verified: (instant) =>
        `Automatic source check on ${instant}: the published documents are unchanged.`,
      unverified: (instant) =>
        `Automatic source check on ${instant}: the published documents could not be checked.`,
      changed: (instant) =>
        `Automatic source check on ${instant}: the published documents have changed.`,
    },
    announcementsReviewed: (date) =>
      `Operator announcements read by hand through ${withSentencePeriod(date)} Later notices are not checked automatically.`,
  },
  schedule: {
    today: 'Today',
    inProgress: 'In progress',
  },
  countdown: {
    heading: 'Countdown',
    untilStart: 'until the collection',
    untilDayStarts: 'until the collection day starts',
    noFurtherDates: 'No further collection dates published',
    noFurtherDatesShown: 'No further collection dates in the period shown',
    hours: 'hrs',
    minutes: 'min',
  },
  window: { from: 'From', to: 'to', oClock: '', timeZone: 'Time zone' },
  waste: {
    residual: 'Residual waste',
    bio: 'Organic waste',
    paper: 'Paper',
    yellow_bag: 'Yellow bag',
    green_waste: 'Garden waste',
    christmas_tree: 'Christmas tree',
    hazardous: 'Hazardous waste',
    small_electronics: 'Small electronics',
  },
  uncovered: {
    invalid: (period) =>
      `The official dates for ${period} could not be verified. Unclear or conflicting dates are hidden.`,
    unreadable: (period) =>
      `The official dates for ${period} could not be loaded right now. Nothing is shown for that time.`,
    notPublished: (period) => `The operator has not published official dates for ${period} yet.`,
    notShown: (period) =>
      `The dates for ${period} are not shown, because the dates before them are incomplete.`,
  },
};

const uk: ScheduleMessages = {
  browse: {
    more: 'Показати наступні дати',
    loaded: 'Наступні дати завантажено.',
    loading: 'Завантажуємо дати…',
    retry: 'Спробувати ще раз',
    failure: 'Не вдалося завантажити наступні дати.',
    end: 'Кінець опублікованого календаря',
  },
  languageName: 'Українська',
  language: { label: 'Мова' },
  appearance: { label: 'Оформлення', light: 'Світле', dark: 'Темне', system: 'Системне' },
  provenance: {
    heading: 'Джерело',
    openSource: 'Відкрити джерело',
    retrieved: 'Отримано',
    fresh: 'Актуально',
    stale: 'Джерело повідомляє про застарілі дані',
    shownPeriod: 'Показаний період',
    publishedWasteTypes: 'Опубліковані типи відходів',
    nextCollection: 'Найближче вивезення',
    details: 'Джерело та деталі',
  },
  household: {
    calculated: 'Обчислено',
    profileQuestion: 'Які баки для сміття є у вас удома?',
    both: 'Коричневий і сірий',
    grey: 'Лише сірий',
    unsure: 'Інші або не знаю',
    completeProfile:
      'Укажіть у налаштуваннях, які у вас контейнери. До того часу видно лише офіційні дати.',
    unsupportedProfile:
      'Для цього випадку ми не можемо розрахувати дати. Офіційні дати доступні. Зателефонуйте оператору за номером 0261 129-4545.',
    applicability: 'Розрахунок діє лише для домогосподарств із коричневим і сірим контейнерами.',
    saveFailed:
      'Не вдалося зберегти зміни. Розрахунок вимкнено до кінця сеансу. Наступного разу перевірте налаштування.',
    selectDay: 'Оберіть день',
    calculatedHint:
      'Обчислено за правилами оператора та підтвердженим днем вивезення, а не з цифрового календаря.',
    movedFrom: (date) => `Перенесено з ${date}`,
    sourceChecked: {
      verified: (instant) =>
        `Автоматична перевірка джерел ${instant}: опубліковані документи без змін.`,
      unverified: (instant) =>
        `Автоматична перевірка джерел ${instant}: опубліковані документи перевірити не вдалося.`,
      changed: (instant) =>
        `Автоматична перевірка джерел ${instant}: опубліковані документи змінено.`,
    },
    announcementsReviewed: (date) =>
      `Повідомлення оператора прочитано вручну до ${withSentencePeriod(date)} Пізніші повідомлення автоматично не перевіряються.`,
  },
  schedule: {
    today: 'Сьогодні',
    inProgress: 'Вивезення триває',
  },
  countdown: {
    heading: 'Зворотний відлік',
    untilStart: 'до вивезення',
    untilDayStarts: 'до початку дня вивезення',
    noFurtherDates: 'Подальші дати вивезення не опубліковані',
    noFurtherDatesShown: 'У показаному періоді подальших дат вивезення немає',
    hours: 'год',
    minutes: 'хв',
  },
  window: { from: 'Від', to: 'до', oClock: '', timeZone: 'Часовий пояс' },
  waste: {
    residual: 'Змішані відходи',
    bio: 'Органічні відходи',
    paper: 'Папір',
    yellow_bag: 'Жовтий мішок',
    green_waste: 'Садові відходи',
    christmas_tree: 'Ялинка',
    hazardous: 'Небезпечні відходи',
    small_electronics: 'Дрібна електроніка',
  },
  uncovered: {
    invalid: (period) =>
      `Офіційні дати на ${period} не вдалося підтвердити. Непевні або суперечливі дані приховано.`,
    unreadable: (period) =>
      `Офіційні дати на ${period} зараз не вдалося завантажити. За цей час нічого не показано.`,
    notPublished: (period) => `Оператор ще не опублікував офіційних дат на ${period}.`,
    notShown: (period) => `Дати на ${period} не показано, бо дати перед ними неповні.`,
  },
};

const ru: ScheduleMessages = {
  browse: {
    more: 'Показать следующие даты',
    loaded: 'Следующие даты загружены.',
    loading: 'Загружаем даты…',
    retry: 'Попробовать ещё раз',
    failure: 'Не удалось загрузить следующие даты.',
    end: 'Конец опубликованного календаря',
  },
  languageName: 'Русский',
  language: { label: 'Язык' },
  appearance: { label: 'Оформление', light: 'Светлое', dark: 'Тёмное', system: 'Системное' },
  provenance: {
    heading: 'Источник',
    openSource: 'Открыть источник',
    retrieved: 'Получено',
    fresh: 'Актуально',
    stale: 'Источник сообщает об устаревших данных',
    shownPeriod: 'Показанный период',
    publishedWasteTypes: 'Опубликованные типы отходов',
    nextCollection: 'Ближайший вывоз',
    details: 'Источник и подробности',
  },
  household: {
    calculated: 'Рассчитано',
    profileQuestion: 'Какие баки для мусора есть у вас дома?',
    both: 'Коричневый и серый',
    grey: 'Только серый',
    unsure: 'Другие или не знаю',
    completeProfile:
      'Укажите в настройках, какие у вас контейнеры. Пока видны только официальные даты.',
    unsupportedProfile:
      'Для этого случая мы не можем рассчитать даты. Официальные даты доступны. Позвоните оператору по номеру 0261 129-4545.',
    applicability: 'Расчёт подходит только для домохозяйств с коричневым и серым контейнерами.',
    saveFailed:
      'Не удалось сохранить изменения. Расчёт отключён до конца сеанса. В следующий раз проверьте настройки.',
    selectDay: 'Выберите день',
    calculatedHint:
      'Рассчитано по правилам оператора и подтверждённому дню вывоза, а не из цифрового календаря.',
    movedFrom: (date) => `Перенесено с ${date}`,
    sourceChecked: {
      verified: (instant) =>
        `Автоматическая проверка источников ${instant}: опубликованные документы без изменений.`,
      unverified: (instant) =>
        `Автоматическая проверка источников ${instant}: опубликованные документы проверить не удалось.`,
      changed: (instant) =>
        `Автоматическая проверка источников ${instant}: опубликованные документы изменились.`,
    },
    announcementsReviewed: (date) =>
      `Сообщения оператора прочитаны вручную до ${withSentencePeriod(date)} Более поздние сообщения автоматически не проверяются.`,
  },
  schedule: {
    today: 'Сегодня',
    inProgress: 'В процессе',
  },
  countdown: {
    heading: 'Обратный отсчёт',
    untilStart: 'до вывоза',
    untilDayStarts: 'до начала дня вывоза',
    noFurtherDates: 'Дальнейшие даты вывоза не опубликованы',
    noFurtherDatesShown: 'В показанном периоде дальнейших дат вывоза нет',
    hours: 'ч',
    minutes: 'мин',
  },
  window: { from: 'С', to: 'до', oClock: '', timeZone: 'Часовой пояс' },
  waste: {
    residual: 'Смешанные отходы',
    bio: 'Органические отходы',
    paper: 'Бумага',
    yellow_bag: 'Жёлтый мешок',
    green_waste: 'Садовые отходы',
    christmas_tree: 'Ёлка',
    hazardous: 'Опасные отходы',
    small_electronics: 'Мелкая электроника',
  },
  uncovered: {
    invalid: (period) =>
      `Официальные даты на ${period} не удалось подтвердить. Неясные или противоречивые данные скрыты.`,
    unreadable: (period) =>
      `Официальные даты на ${period} сейчас не удалось загрузить. За это время ничего не показано.`,
    notPublished: (period) => `Оператор ещё не опубликовал официальные даты на ${period}.`,
    notShown: (period) => `Даты на ${period} не показаны, потому что даты перед ними неполные.`,
  },
};

export const SCHEDULE_MESSAGES: Record<Locale, ScheduleMessages> = { de, en, uk, ru };
