import { addDays, addMinutes, differenceInMinutes, endOfDay, format, startOfDay, startOfHour } from 'date-fns';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { useReminderSettings } from '@/stores/settings-store';
import { RecurrenceFrequency, type CalendarEvent } from '@/utils/calendar/calendar-types';
import { getRecurrencePattern } from '@/utils/calendar/eventDataProcessing';

import { Choice, ChoiceSheet } from '../components/choose';
import { DateTimeField } from '../components/date-time';
import { attempt } from '../components/errors';
import { ReminderChoiceField } from '../components/reminder-choice';
import { Button, Field, Message, Page, TextField, Toggle, Txt } from '../components/ui';
import { dayFromKey, eventsOfDay } from '../data/days';
import {
  addEvent,
  changeEvent,
  isSeries,
  removeEvent,
  storedEvent,
  useData,
  visibleEvents,
  type EventDraft,
  type SeriesScope,
} from '../data/store';
import { useTexts } from '../i18n/language';

function nextFullHour(day: Date): Date {
  const now = new Date();
  const start = startOfHour(addMinutes(now, 60));
  const onDay = startOfDay(day);
  onDay.setHours(start.getHours());
  return onDay;
}

function newDraft(day: Date, minutes: number | null, calendarId: string): EventDraft {
  const start = minutes === null ? nextFullHour(day) : addMinutes(startOfDay(day), minutes);
  return {
    title: '',
    description: '',
    location: '',
    calendarId,
    start,
    end: addMinutes(start, 60),
    isAllDay: false,
    frequency: RecurrenceFrequency.None,
    interval: 1,
    repeatUntil: null,
    reminder: null,
  };
}

function draftOf(event: CalendarEvent): EventDraft {
  const pattern = getRecurrencePattern(storedEvent(event.id) ?? event);
  return {
    title: event.title,
    description: event.description ?? '',
    location: event.location ?? '',
    calendarId: event.calendar_id,
    start: new Date(event.start_time),
    end: new Date(event.end_time),
    isAllDay: event.all_day,
    frequency: pattern?.frequency ?? RecurrenceFrequency.None,
    interval: pattern?.interval ?? 1,
    repeatUntil: pattern?.endDate ? format(pattern.endDate, 'yyyy-MM-dd') : null,
    reminder: event.reminder ?? null,
  };
}

export function EventScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; day?: string; minutes?: string }>();
  const { calendars } = useData();
  const reminders = useReminderSettings();
  const day = useMemo(() => (params.day ? dayFromKey(params.day) : new Date()), [params.day]);
  const writable = calendars.filter((calendar) => calendar.type !== 'ics');

  // A repeated date has no entry of its own: it is found through its day.
  const [event] = useState(() => {
    if (!params.id) return null;
    const data = useData.getState();
    return eventsOfDay(visibleEvents(data), day).find(({ id }) => id === params.id) ?? storedEvent(params.id) ?? null;
  });
  const [original] = useState(() =>
    event
      ? draftOf(event)
      : newDraft(day, params.minutes ? Number(params.minutes) : null, (writable.find((calendar) => calendar.is_default) ?? writable[0])?.id ?? ''),
  );
  const [draft, setDraft] = useState(original);
  const [asksScopeFor, setAsksScopeFor] = useState<'save' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const change = (changes: Partial<EventDraft>) => setDraft((current) => ({ ...current, ...changes }));

  const isReadOnly = event !== null && calendars.find((calendar) => calendar.id === event.calendar_id)?.type === 'ics';
  const series = event !== null && isSeries(event);
  const title = t(isReadOnly ? 'calendar.viewEvent' : event ? 'calendar.editEvent' : 'calendar.addEvent');
  const back = () => router.back();

  if (params.id && !event) {
    return (
      <Page title={title} onBack={back} backIcon="close" backLabel={t('common.close')}>
        <Message>{t('mobile.eventGone')}</Message>
      </Page>
    );
  }

  const endsTooEarly = draft.isAllDay ? startOfDay(draft.end) < startOfDay(draft.start) : draft.end <= draft.start;
  const repeatChanged =
    draft.frequency !== original.frequency || draft.interval !== original.interval || draft.repeatUntil !== original.repeatUntil;

  /** Moving the start takes the end along, so the length stays. */
  const setStart = (start: Date) => change({ start, end: addMinutes(start, Math.max(0, differenceInMinutes(draft.end, draft.start))) });

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    const worked = await attempt(action);
    setBusy(false);
    if (worked) back();
  };
  const save = (scope: SeriesScope) => void run(() => (event ? changeEvent(event, draft, scope) : addEvent(draft)));
  const remove = (scope: SeriesScope) => void run(() => removeEvent(event!, scope));

  const frequencies = [
    { value: RecurrenceFrequency.None, label: t('mobile.noRepeat') },
    { value: RecurrenceFrequency.Daily, label: t('calendar.daily') },
    { value: RecurrenceFrequency.Weekly, label: t('calendar.weekly') },
    { value: RecurrenceFrequency.Monthly, label: t('calendar.monthly') },
    { value: RecurrenceFrequency.Yearly, label: t('calendar.yearly') },
  ];
  const intervalText = {
    [RecurrenceFrequency.Daily]: 'calendar.everyXDays',
    [RecurrenceFrequency.Weekly]: 'calendar.everyXWeeks',
    [RecurrenceFrequency.Monthly]: 'calendar.everyXMonths',
    [RecurrenceFrequency.Yearly]: 'calendar.everyXYears',
  } as Record<string, string>;
  if (!frequencies.some(({ value }) => value === draft.frequency)) {
    frequencies.push({ value: draft.frequency, label: t('mobile.otherRepeat') });
  }

  const canSave = draft.title.trim() !== '' && draft.calendarId !== '' && !endsTooEarly;

  return (
    <Page
      title={title}
      onBack={back}
      backIcon="close"
      backLabel={t('common.cancel')}
      action={
        !isReadOnly && (
          <Button
            label={t('common.save')}
            busy={busy}
            disabled={!canSave}
            onPress={() => (series ? setAsksScopeFor('save') : save('all'))}
            className="mr-2"
          />
        )
      }
    >
      <View pointerEvents={isReadOnly ? 'none' : 'auto'} className="gap-5">
        {isReadOnly && <Message>{t('mobile.subscribedEvent')}</Message>}
        <TextField label={t('calendar.eventTitle')} value={draft.title} onChangeText={(text) => change({ title: text })} autoFocus={!event} />
        <Toggle
          label={t('calendar.allDay')}
          value={draft.isAllDay}
          onChange={(isAllDay) => {
            const start = isAllDay ? startOfDay(draft.start) : nextFullHour(draft.start);
            change({ isAllDay, start, end: isAllDay ? endOfDay(draft.end) : addMinutes(start, 60) });
          }}
        />
        <Field label={t('mobile.starts')}>
          <View className="flex-row gap-2">
            <DateTimeField className="flex-[3]" mode="date" label={t('calendar.startDate')} value={draft.start} onChange={setStart} />
            {!draft.isAllDay && <DateTimeField className="flex-[2]" mode="time" label={t('calendar.startTime')} value={draft.start} onChange={setStart} />}
          </View>
        </Field>
        <Field label={t('mobile.ends')}>
          <View className="flex-row gap-2">
            <DateTimeField className="flex-[3]" mode="date" label={t('calendar.endDate')} value={draft.end} onChange={(end) => change({ end })} />
            {!draft.isAllDay && <DateTimeField className="flex-[2]" mode="time" label={t('calendar.endTime')} value={draft.end} onChange={(end) => change({ end })} />}
          </View>
        </Field>
        {endsTooEarly && <Message kind="alert">{t('mobile.endBeforeStart')}</Message>}

        <Choice label={t('calendar.recurrenceFrequency')} options={frequencies} value={draft.frequency} onChange={(frequency) => change({ frequency })} />
        {draft.frequency !== RecurrenceFrequency.None && (
          <>
            {intervalText[draft.frequency] && (
              <Choice
                label={t('mobile.howOften')}
                options={Array.from({ length: Math.max(12, draft.interval) }, (_, index) => ({
                  value: index + 1,
                  label: index === 0 ? frequencies.find(({ value }) => value === draft.frequency)!.label : t(intervalText[draft.frequency], { interval: index + 1 }),
                }))}
                value={draft.interval}
                onChange={(interval) => change({ interval })}
              />
            )}
            <Field label={t('mobile.repeatUntil')}>
              <DateTimeField
                mode="date"
                label={t('mobile.repeatUntil')}
                value={draft.repeatUntil ? dayFromKey(draft.repeatUntil) : null}
                placeholder={t('mobile.noEnd')}
                onChange={(until) => change({ repeatUntil: format(until < draft.start ? addDays(draft.start, 1) : until, 'yyyy-MM-dd') })}
              />
              {draft.repeatUntil && <Button kind="link" label={t('mobile.removeEnd')} onPress={() => change({ repeatUntil: null })} />}
            </Field>
          </>
        )}

        <ReminderChoiceField
          label={t('reminders.reminder')}
          value={draft.reminder}
          onChange={(reminder) => change({ reminder })}
          standard={reminders.beforeEvents}
          dayTime={draft.isAllDay ? reminders.dayTime : undefined}
        />
        {!isReadOnly && (
          <Choice
            label={t('calendar.calendar')}
            options={writable.map((calendar) => ({ value: calendar.id, label: calendar.name, color: calendar.color }))}
            value={draft.calendarId}
            onChange={(calendarId) => change({ calendarId })}
          />
        )}
        <TextField label={t('calendar.location')} value={draft.location} onChangeText={(text) => change({ location: text })} />
        <TextField label={t('calendar.eventDescription')} value={draft.description} onChangeText={(text) => change({ description: text })} multiline textAlignVertical="top" className="min-h-24" />
      </View>

      {event && !isReadOnly && (
        <Button kind="alert" icon="trash-outline" label={t('calendar.deleteEvent')} disabled={busy} onPress={() => setAsksScopeFor('delete')} />
      )}

      <ChoiceSheet<SeriesScope>
        title={t(asksScopeFor === 'delete' ? (series ? 'calendar.deleteRecurringTitle' : 'calendar.deleteConfirmTitle') : 'calendar.modifyRecurringTitle')}
        visible={asksScopeFor !== null}
        onClose={() => setAsksScopeFor(null)}
        onChoose={asksScopeFor === 'delete' ? remove : save}
        options={
          asksScopeFor === 'delete'
            ? series
              ? [
                  { value: 'this', label: t('calendar.deleteThisOccurrence'), isAlert: true },
                  { value: 'future', label: t('calendar.deleteThisAndFuture'), isAlert: true },
                  { value: 'all', label: t('calendar.deleteAllInSeries'), isAlert: true },
                ]
              : [{ value: 'all', label: t('calendar.deleteEvent'), isAlert: true }]
            : [
                // A new rule cannot be for one date only
                ...(repeatChanged ? [] : [{ value: 'this' as const, label: t('calendar.modifyThisOccurrence') }]),
                { value: 'future', label: t('calendar.modifyThisAndFuture') },
                { value: 'all', label: t('calendar.modifyAllInSeries') },
              ]
        }
      />
      {event?.is_group_event && <Txt className="text-sm text-ink-soft">{t('mobile.groupHint')}</Txt>}
    </Page>
  );
}
