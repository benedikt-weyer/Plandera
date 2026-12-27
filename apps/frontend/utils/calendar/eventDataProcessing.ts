import { CalendarEvent, Calendar, RecurrencePattern, RecurrenceFrequency } from '@/utils/calendar/calendar-types';
import { isValid } from 'date-fns';
import { deserializeRecurrencePattern } from './recurrence';
import { parseRRule } from './rrule';

import { combineDateAndTime, createRecurrencePattern } from './recurrenceHelpers';

/**
 * Processes and validates event data before encryption
 */
export const processEventData = (values: any, calendars: Calendar[]) => {
  const startDateTime = combineDateAndTime(values.startDate, values.startTime || '00:00');
  const endDateTime = combineDateAndTime(values.endDate, values.endTime || '23:59');
  
  const recurrencePattern = createRecurrencePattern(
    values.recurrenceFrequency,
    values.recurrenceInterval,
    values.recurrenceEndDate,
    values.daysOfWeek
  );
  
  const calendar = calendars.find(cal => cal.id === values.calendarId);
  
  const eventData = {
    title: values.title.trim(),
    description: values.description?.trim() ?? '',
    location: values.location?.trim() ?? '',
    calendarId: values.calendarId,
    isAllDay: values.isAllDay ?? false,
    startTime: startDateTime.toISOString(),
    endTime: endDateTime.toISOString(),
    recurrenceFrequency: values.recurrenceFrequency,
    recurrenceEndDate: values.recurrenceEndDate ? new Date(values.recurrenceEndDate).toISOString() : undefined,
    recurrenceInterval: values.recurrenceInterval,
    daysOfWeek: values.daysOfWeek
  };
  
  return {
    eventData,
    startDateTime,
    endDateTime,
    recurrencePattern,
    calendar
  };
};

/**
 * Sorts events by start time
 */
export const sortEventsByStartTime = (events: CalendarEvent[]): CalendarEvent[] => {
  return events
    .filter(event => isValid(new Date(event.start_time)))
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
};

/**
 * Extract recurrence pattern from a CalendarEvent
 */
export const getRecurrencePattern = (event: CalendarEvent): RecurrencePattern | undefined => {
  const rule = event.recurrence_rule;
  if (!rule) {
    return undefined;
  }
  try {
    // Events copied from a subscribed calendar may still hold the calendar file's own rule.
    if (typeof rule === 'string' && rule.startsWith('FREQ=')) {
      return parseRRule(rule, new Date(event.start_time)) ?? undefined;
    }
    return deserializeRecurrencePattern(typeof rule === 'string' ? JSON.parse(rule) : rule);
  } catch (error) {
    console.error('Failed to parse recurrence rule:', rule, error);
    return undefined;
  }
};

/**
 * Check if an event has recurrence
 */
export const hasRecurrence = (event: CalendarEvent): boolean => {
  const pattern = getRecurrencePattern(event);
  return pattern !== undefined && pattern.frequency !== RecurrenceFrequency.None;
};
