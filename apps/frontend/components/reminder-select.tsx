'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/utils/context/LanguageContext';
import {
  TIMED_REMINDER_CHOICES,
  WHOLE_DAY_REMINDER_CHOICES,
  wholeDayChoice,
  type ReminderChoice,
} from '@/utils/reminders/reminders';

interface ReminderSelectProps {
  readonly id?: string;
  readonly className?: string;
  /** Null: the choice in the settings, only offered with `standard`. */
  readonly value: ReminderChoice | null;
  readonly onChange: (value: ReminderChoice | null) => void;
  /** The choice in the settings, for an event that can have its own. */
  readonly standard?: ReminderChoice;
  /** For whole-day events: the time of day they are reminded of. */
  readonly dayTime?: string;
  readonly disabled?: boolean;
}

export function ReminderSelect({ id, className, value, onChange, standard, dayTime, disabled }: ReminderSelectProps) {
  const { t } = useTranslation();

  const label = (choice: ReminderChoice) => {
    if (choice === 'none') return t('reminders.none');
    if (dayTime) {
      const days = wholeDayChoice(choice) / (24 * 60);
      if (days === 0) return t('reminders.sameDay', { time: dayTime });
      return days === 1 ? t('reminders.dayBeforeAt', { time: dayTime }) : t('reminders.daysBeforeAt', { count: days, time: dayTime });
    }
    if (choice === 0) return t('reminders.atStart');
    if (choice < 60) return t('reminders.minutesBefore', { count: choice });
    if (choice < 24 * 60) return t(choice === 60 ? 'reminders.hourBefore' : 'reminders.hoursBefore', { count: choice / 60 });
    return t(choice === 24 * 60 ? 'reminders.dayBefore' : 'reminders.daysBefore', { count: choice / (24 * 60) });
  };

  const shown = typeof value === 'number' && dayTime ? wholeDayChoice(value) : value;
  const choices = [...(dayTime ? WHOLE_DAY_REMINDER_CHOICES : TIMED_REMINDER_CHOICES)];
  if (typeof shown === 'number' && !choices.includes(shown)) {
    choices.push(shown);
    choices.sort((a, b) => a - b);
  }

  return (
    <Select
      value={String(shown ?? 'standard')}
      onValueChange={(chosen) => onChange(chosen === 'standard' ? null : chosen === 'none' ? 'none' : Number(chosen))}
      disabled={disabled}
    >
      <SelectTrigger id={id} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {standard !== undefined && (
          <SelectItem value="standard">{t('reminders.standard', { choice: label(standard) })}</SelectItem>
        )}
        <SelectItem value="none">{t('reminders.none')}</SelectItem>
        {choices.map((choice) => (
          <SelectItem key={choice} value={String(choice)}>{label(choice)}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
