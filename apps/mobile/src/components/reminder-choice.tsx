import {
  TIMED_REMINDER_CHOICES,
  WHOLE_DAY_REMINDER_CHOICES,
  wholeDayChoice,
  type ReminderChoice,
} from '@/utils/reminders/reminders';

import { useTexts, type Translate } from '../i18n/language';
import { Choice, type Option } from './choose';

function labelOf(t: Translate, choice: ReminderChoice, dayTime?: string): string {
  if (choice === 'none') return t('reminders.none');
  if (dayTime) {
    const days = wholeDayChoice(choice) / (24 * 60);
    if (days === 0) return t('reminders.sameDay', { time: dayTime });
    return t(days === 1 ? 'reminders.dayBeforeAt' : 'reminders.daysBeforeAt', { count: days, time: dayTime });
  }
  if (choice === 0) return t('reminders.atStart');
  if (choice < 60) return t('reminders.minutesBefore', { count: choice });
  if (choice < 24 * 60) return t(choice === 60 ? 'reminders.hourBefore' : 'reminders.hoursBefore', { count: choice / 60 });
  return t(choice === 24 * 60 ? 'reminders.dayBefore' : 'reminders.daysBefore', { count: choice / (24 * 60) });
}

/** `standard`: the choice in the settings, for an event that can have its own. `dayTime`: for whole-day events. */
export function ReminderChoiceField({ label, hint, value, onChange, standard, dayTime }: {
  readonly label: string;
  readonly hint?: string;
  readonly value: ReminderChoice | null;
  readonly onChange: (value: ReminderChoice | null) => void;
  readonly standard?: ReminderChoice;
  readonly dayTime?: string;
}) {
  const { t } = useTexts();
  const shown = typeof value === 'number' && dayTime ? wholeDayChoice(value) : value;
  const choices = [...(dayTime ? WHOLE_DAY_REMINDER_CHOICES : TIMED_REMINDER_CHOICES)];
  if (typeof shown === 'number' && !choices.includes(shown)) choices.push(shown);
  const options: Option<ReminderChoice | null>[] = [
    ...(standard !== undefined ? [{ value: null, label: t('reminders.standard', { choice: labelOf(t, standard, dayTime) }) }] : []),
    { value: 'none' as const, label: t('reminders.none') },
    ...choices.sort((a, b) => a - b).map((choice) => ({ value: choice, label: labelOf(t, choice, dayTime) })),
  ];
  return <Choice label={label} hint={hint} options={options} value={shown} onChange={onChange} />;
}
