import {
  endOfDay,
  format,
  parse,
  isValid,
  endOfMonth,
  endOfWeek,
  eachDayOfInterval,
  isWithinInterval,
  isSameDay,
  startOfMonth,
  startOfDay,
  startOfWeek,
} from "date-fns";
import {
  CalendarEvent,
  Calendar,
  RecurrenceFrequency,
  RecurrencePattern,
} from "./calendar-types";
import { getRecurrencePattern } from "./eventDataProcessing";
import { isExceptionDate, occurrences } from "./recurrence";

// Generate time slots for the calendar (hourly intervals)
export const generateTimeSlots = (startHour = 0, endHour = 24) => {
  const slots = [];

  for (let hour = startHour; hour < endHour; hour++) {
    // Format hours with leading zeros for consistency
    const formattedHour = hour.toString().padStart(2, "0");
    slots.push(`${formattedHour}:00`);
  }

  return slots;
};

// Get the days of the current week
export const getDaysOfWeek = (currentWeek: Date, weekStartsOn: 0 | 1 = 1) => {
  return eachDayOfInterval({
    start: currentWeek,
    end: endOfWeek(currentWeek, { weekStartsOn }),
  });
};

export const filterEventsForRange = (
  events: CalendarEvent[],
  rangeStart: Date,
  rangeEnd: Date,
) => {
  if (!events.length) return [];
  const allEventsForRange: CalendarEvent[] = [];

  events.forEach((event) => {
    const eventStartTime = new Date(event.start_time);
    const eventEndTime = new Date(event.end_time);
    const originalEventInRange =
      isWithinInterval(eventStartTime, { start: rangeStart, end: rangeEnd }) ||
      isWithinInterval(eventEndTime, { start: rangeStart, end: rangeEnd }) ||
      (eventStartTime < rangeStart && eventEndTime > rangeEnd);

    if (
      originalEventInRange &&
      !(event.recurrence_rule && isExceptionDate(eventStartTime, event.recurrence_exception))
    ) {
      allEventsForRange.push(event);
    }

    const recurrencePattern = getRecurrencePattern(event);
    if (
      recurrencePattern &&
      recurrencePattern.frequency !== RecurrenceFrequency.None
    ) {
      const recurrenceInstances = generateRecurrenceInstancesInRange(
        event,
        rangeStart,
        rangeEnd,
        recurrencePattern,
      );

      allEventsForRange.push(...recurrenceInstances);
    }
  });

  return allEventsForRange;
};

export const filterEventsForDay = (
  events: CalendarEvent[],
  currentDate: Date,
) => {
  const rangeStart = startOfDay(currentDate);
  const rangeEnd = endOfDay(currentDate);
  return filterEventsForRange(events, rangeStart, rangeEnd);
};

// Filter events for the current week
export const filterEventsForWeek = (
  events: CalendarEvent[],
  currentWeek: Date,
  weekStartsOn: 0 | 1 = 1,
) => {
  const weekStart = currentWeek;
  const weekEnd = endOfWeek(currentWeek, { weekStartsOn });
  return filterEventsForRange(events, weekStart, weekEnd);
};

export const filterEventsForMonth = (
  events: CalendarEvent[],
  currentDate: Date,
  weekStartsOn: 0 | 1 = 1,
) => {
  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(currentDate);
  const rangeStart = startOfWeek(monthStart, { weekStartsOn });
  const rangeEnd = endOfWeek(monthEnd, { weekStartsOn });
  return filterEventsForRange(events, rangeStart, rangeEnd);
};

/**
 * Generates recurring instances of an event within a specified date range
 */
export const generateRecurrenceInstancesInRange = (
  baseEvent: CalendarEvent,
  rangeStart: Date,
  rangeEnd: Date,
  recurrencePattern: RecurrencePattern,
): CalendarEvent[] => {
  const instances: CalendarEvent[] = [];

  const { endDate } = recurrencePattern;

  // If the original event is after the range end, no need to continue
  const baseEventStartTime = new Date(baseEvent.start_time);
  const baseEventEndTime = new Date(baseEvent.end_time);

  if (baseEventStartTime > rangeEnd) {
    return instances;
  }

  // If an end date is specified and it's before the range start, no events
  if (endDate && endDate < rangeStart) {
    return instances;
  }

  // Calculate the event duration in milliseconds to maintain for each instance
  const eventDuration =
    baseEventEndTime.getTime() - baseEventStartTime.getTime();

  if (
    !isValid(baseEventStartTime) ||
    !isValid(baseEventEndTime) ||
    eventDuration <= 0
  ) {
    console.error(
      "[generateRecurrenceInstancesInRange] Invalid baseEvent startTime, endTime, or duration:",
      JSON.stringify({
        id: baseEvent.id,
        startTime: baseEvent.start_time,
        endTime: baseEvent.end_time,
        duration: eventDuration,
      }),
    );
    return instances; // Return empty if dates are invalid or duration is non-positive
  }

  // An instance that starts before the range can still reach into it.
  const from = new Date(rangeStart.getTime() - eventDuration);

  for (const startTime of occurrences(baseEventStartTime, recurrencePattern, from)) {
    if (startTime > rangeEnd) {
      break;
    }
    const endTime = new Date(startTime.getTime() + eventDuration);
    if (
      endTime < rangeStart ||
      // The original event is not an instance; the callers add it themselves.
      isSameDay(startTime, baseEventStartTime) ||
      isExceptionDate(startTime, baseEvent.recurrence_exception)
    ) {
      continue;
    }
    instances.push({
      ...baseEvent,
      id: `${baseEvent.id}-recurrence-${format(startTime, "yyyy-MM-dd")}`,
      start_time: startTime.toISOString(),
      end_time: endTime.toISOString(),
    });
  }

  return instances;
};

/**
 * Format validation schema
 */
export const validateTimeRange = (
  startTime: string,
  endTime: string,
): boolean => {
  const start = parse(startTime, "yyyy-MM-dd'T'HH:mm", new Date());
  const end = parse(endTime, "yyyy-MM-dd'T'HH:mm", new Date());
  return isValid(start) && isValid(end) && end > start;
};

// Ensure all events have calendar properties properly set
export const ensureCalendarPropertiesOnEvents = (
  events: CalendarEvent[],
  calendars: Calendar[],
): CalendarEvent[] => {
  if (!events.length || !calendars.length) return events;

  return events.map((event) => {
    // Since CalendarEvent is now CalendarEventDecrypted, we don't need to add calendar objects
    // The calendar information should be looked up separately when needed
    return event;
  });
};
