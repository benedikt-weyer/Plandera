import { addDays, addWeeks, differenceInCalendarWeeks, format, getISOWeek, isSameDay, isToday, startOfDay, startOfWeek } from 'date-fns';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useWeekStartDay } from '@/stores/settings-store';
import { calculateEventLayout } from '@/utils/calendar/calendar-render';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';

import { LoadingLine, OfflineLine, PlanLine } from '../components/status';
import { Button, IconButton, Txt } from '../components/ui';
import { dayFromKey, dayKey, eventsOfDay, isWholeDayOn, minutesOnDay } from '../data/days';
import { refresh, useData, visibleEvents } from '../data/store';
import { useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';

const HOUR = 60;
/** Half of an hour's label stands above its line. */
const LABEL = 12;
const GUTTER = 52;
const WEEKS_AROUND = 260;
const LIST_DAYS = 60;

/** A calendar's colour, with a wash of it as the ground; the text on it stays ink. */
export function useEventColors() {
  const colors = useColors();
  const calendars = useData((state) => state.calendars);
  return useMemo(() => {
    const byId = new Map(calendars.map((calendar) => [calendar.id, calendar.color]));
    return (event: CalendarEvent) => {
      const color = byId.get(event.calendar_id);
      const bar = color && /^#[0-9a-f]{6}$/i.test(color) ? color : colors.lineStrong;
      return { bar, wash: `${bar}${colors.isDark ? '40' : '26'}` };
    };
  }, [calendars, colors.isDark]);
}

const timeOf = (event: CalendarEvent) => `${format(new Date(event.start_time), 'HH:mm')} – ${format(new Date(event.end_time), 'HH:mm')}`;

export function CalendarScreen() {
  const { t, locale } = useTexts();
  const router = useRouter();
  const { day: dayParam } = useLocalSearchParams<{ day?: string }>();
  const [day, setDay] = useState(() => startOfDay(dayParam ? dayFromKey(dayParam) : new Date()));
  const [showsList, setShowsList] = useState(() => localStorage.getItem('calendar_view') === 'list');
  const data = useData();
  const events = useMemo(() => visibleEvents(data), [data.calendars, data.events, data.subscribedEvents]);

  useEffect(() => {
    if (dayParam) setDay(startOfDay(dayFromKey(dayParam)));
  }, [dayParam]);

  const open = useCallback(
    (event: CalendarEvent) => router.push({ pathname: '/event', params: { id: event.id, day: dayKey(new Date(event.start_time)) } }),
    [router],
  );
  const create = (minutes?: number) =>
    router.push({ pathname: '/event', params: { day: dayKey(day), ...(minutes !== undefined && { minutes: String(minutes) }) } });

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <View className="min-h-14 flex-row items-center pl-4 pr-1">
        <Txt accessibilityRole="header" numberOfLines={1} className="flex-1 text-xl font-medium">
          {format(day, 'LLLL yyyy', { locale })}
        </Txt>
        {!isToday(day) && <Button kind="link" label={t('common.today')} onPress={() => setDay(startOfDay(new Date()))} />}
        <IconButton
          name={showsList ? 'calendar-outline' : 'list-outline'}
          label={t(showsList ? 'mobile.showDay' : 'mobile.showList')}
          onPress={() => {
            localStorage.setItem('calendar_view', showsList ? 'day' : 'list');
            setShowsList(!showsList);
          }}
        />
        <IconButton name="add" label={t('calendar.addEvent')} onPress={() => create()} />
      </View>
      <WeekStrip day={day} events={events} onChoose={setDay} />
      <LoadingLine />
      <OfflineLine />
      <PlanLine />
      {showsList ? <EventList from={day} events={events} onOpen={open} /> : <DayView day={day} events={events} onOpen={open} onCreate={create} />}
    </SafeAreaView>
  );
}

function WeekStrip({ day, events, onChoose }: { readonly day: Date; readonly events: CalendarEvent[]; readonly onChoose: (day: Date) => void }) {
  const { width } = useWindowDimensions();
  const weekStartsOn = useWeekStartDay();
  const list = useRef<FlatList<number>>(null);
  const [firstWeek] = useState(() => addWeeks(new Date(), -WEEKS_AROUND));
  const indexOf = (date: Date) => Math.max(0, Math.min(WEEKS_AROUND * 2, differenceInCalendarWeeks(date, firstWeek, { weekStartsOn })));
  const index = indexOf(day);
  const shown = useRef(index);

  useEffect(() => {
    if (shown.current === index) return;
    list.current?.scrollToIndex({ index, animated: Math.abs(shown.current - index) < 3 });
    shown.current = index;
  }, [index]);

  return (
    <View className="border-b border-line pb-2">
      <FlatList
        ref={list}
        key={`${width}-${weekStartsOn}`}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        data={WEEKS}
        keyExtractor={String}
        initialScrollIndex={index}
        initialNumToRender={1}
        maxToRenderPerBatch={2}
        windowSize={3}
        getItemLayout={(_data, position) => ({ length: width, offset: width * position, index: position })}
        onMomentumScrollEnd={({ nativeEvent }) => {
          const next = Math.round(nativeEvent.contentOffset.x / width);
          if (next === shown.current) return;
          const weeks = next - shown.current;
          shown.current = next;
          onChoose(addWeeks(day, weeks)); // The same weekday, one swipe further
        }}
        renderItem={({ item }) => (
          <Week start={startOfWeek(addWeeks(firstWeek, item), { weekStartsOn })} width={width} chosen={day} events={events} onChoose={onChoose} />
        )}
      />
    </View>
  );
}

const WEEKS = Array.from({ length: WEEKS_AROUND * 2 + 1 }, (_, index) => index);

const Week = memo(function Week({ start, width, chosen, events, onChoose }: {
  readonly start: Date;
  readonly width: number;
  readonly chosen: Date;
  readonly events: CalendarEvent[];
  readonly onChoose: (day: Date) => void;
}) {
  const { t, locale } = useTexts();
  const days = Array.from({ length: 7 }, (_, index) => addDays(start, index));
  const busy = useMemo(() => days.map((day) => eventsOfDay(events, day).length > 0), [events, start.getTime()]);
  return (
    <View style={{ width }} className="flex-row px-1" accessibilityLabel={t('mobile.weekNumber', { number: getISOWeek(addDays(start, 3)) })}>
      {days.map((day, index) => {
        const isChosen = isSameDay(day, chosen);
        return (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={format(day, 'PPPP', { locale })}
            accessibilityState={{ selected: isChosen }}
            onPress={() => onChoose(day)}
            className="flex-1 items-center gap-1 py-1"
          >
            <Txt className="text-xs text-ink-soft">{format(day, 'EEEEEE', { locale })}</Txt>
            <View className={`h-10 w-10 items-center justify-center rounded-full border ${isChosen ? 'bg-action' : 'bg-transparent'} ${isToday(day) && !isChosen ? 'border-line-strong' : 'border-transparent'}`}>
              <Txt className={`${isChosen ? 'text-on-action' : ''} ${isToday(day) || isChosen ? 'font-medium' : ''}`}>{day.getDate()}</Txt>
            </View>
            {/* The slate bar: something is planned */}
            <View className={`h-1 w-4 rounded-full ${busy[index] ? 'bg-line-strong' : 'bg-transparent'}`} />
          </Pressable>
        );
      })}
    </View>
  );
});

function DayView({ day, events, onOpen, onCreate }: {
  readonly day: Date;
  readonly events: CalendarEvent[];
  readonly onOpen: (event: CalendarEvent) => void;
  readonly onCreate: (minutes: number) => void;
}) {
  const { t } = useTexts();
  const colors = useColors();
  const colorsOf = useEventColors();
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth);
  const refreshing = useData((state) => state.refreshing && state.loaded);
  const scroll = useRef<ScrollView>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const { wholeDay, groups, layouts } = useMemo(() => {
    const all = eventsOfDay(events, day);
    const timed = all.filter((event) => !isWholeDayOn(event, day));
    return {
      wholeDay: all.filter((event) => isWholeDayOn(event, day)),
      groups: timed.filter((event) => event.is_group_event),
      layouts: calculateEventLayout(timed.filter((event) => !event.is_group_event)),
    };
  }, [events, day]);

  const dayId = dayKey(day);
  useEffect(() => {
    // Start where the day starts: at the first event, or now, or at eight.
    const first = Math.min(8 * 60, ...[...groups, ...layouts.map(({ event }) => event)].map((event) => minutesOnDay(event, day).from));
    const from = isToday(day) ? new Date().getHours() * 60 : first;
    scroll.current?.scrollTo({ y: Math.max(0, ((from - 60) / 60) * HOUR - LABEL), animated: false });
  }, [dayId]);

  const lane = width - GUTTER - 8;
  const place = (event: CalendarEvent) => {
    const { from, to } = minutesOnDay(event, day);
    return { top: (from / 60) * HOUR, height: Math.max(24, ((to - from) / 60) * HOUR - 2) };
  };

  return (
    <>
      {wholeDay.length > 0 && (
        <View className="gap-1 border-b border-line px-2 py-2">
          {wholeDay.map((event) => {
            const { bar, wash } = colorsOf(event);
            return (
              <Pressable
                key={event.id}
                accessibilityRole="button"
                accessibilityLabel={`${event.title}, ${t('calendar.allDay')}`}
                onPress={() => onOpen(event)}
                style={{ backgroundColor: wash, borderLeftColor: bar }}
                className="min-h-11 justify-center rounded-block border-l-4 px-3 active:opacity-70"
              >
                <Txt numberOfLines={1}>{event.title}</Txt>
              </Pressable>
            );
          })}
        </View>
      )}
      <ScrollView
        ref={scroll}
        className="flex-1"
        contentOffset={{ x: 0, y: 7 * HOUR - LABEL }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.inkSoft} colors={[colors.action]} progressBackgroundColor={colors.surface} />}
      >
        <View style={{ height: 24 * HOUR + 12 }}>
          {HOURS.map((hour) => (
            <Pressable
              key={hour}
              accessibilityRole="button"
              accessibilityLabel={t('mobile.addAt', { time: `${String(hour).padStart(2, '0')}:00` })}
              onPress={() => onCreate(hour * 60)}
              style={{ top: hour * HOUR, height: HOUR }}
              className="absolute left-0 right-0 flex-row active:bg-sunk"
            >
              <Txt style={{ width: GUTTER }} className="-mt-2 pr-2 text-right text-xs text-ink-soft">{hour === 0 ? '' : `${String(hour).padStart(2, '0')}:00`}</Txt>
              <View className="flex-1 border-t border-line" />
            </Pressable>
          ))}
          {groups.map((event) => {
            const { bar, wash } = colorsOf(event);
            return (
              <Pressable
                key={event.id}
                accessibilityRole="button"
                accessibilityLabel={`${event.title}, ${timeOf(event)}`}
                onPress={() => onOpen(event)}
                style={{ ...place(event), left: GUTTER, width: lane, borderColor: bar, backgroundColor: wash }}
                className="absolute rounded-block border border-dashed px-2 py-0.5"
              >
                <Txt numberOfLines={1} className="text-xs text-ink-soft">{event.title}</Txt>
              </Pressable>
            );
          })}
          {layouts.map(({ event, column, columnSpan, totalColumns }) => {
            const { bar, wash } = colorsOf(event);
            const box = place(event);
            const inset = event.parent_group_event_id ? 10 : 0;
            const columnWidth = (lane - inset) / totalColumns;
            return (
              <Pressable
                key={event.id}
                accessibilityRole="button"
                accessibilityLabel={`${event.title}, ${timeOf(event)}`}
                onPress={() => onOpen(event)}
                style={{ ...box, left: GUTTER + inset + column * columnWidth, width: columnWidth * columnSpan - 3, borderLeftColor: bar }}
                className="absolute overflow-hidden rounded-block border-l-4 bg-surface active:opacity-70"
              >
                <View style={{ backgroundColor: wash }} className="flex-1 px-2 py-0.5">
                  <Txt numberOfLines={box.height > 60 ? 2 : 1} className="text-sm font-medium">{event.title}</Txt>
                  {box.height > 40 && <Txt numberOfLines={1} className="text-xs text-ink-soft">{[timeOf(event), event.location].filter(Boolean).join(', ')}</Txt>}
                </View>
              </Pressable>
            );
          })}
          {isSameDay(now, day) && (
            <View pointerEvents="none" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR, left: GUTTER - 4 }} className="absolute right-0 h-0.5 bg-ink">
              <View className="absolute -top-1 h-2.5 w-2.5 rounded-full bg-ink" />
            </View>
          )}
        </View>
      </ScrollView>
    </>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function EventList({ from, events, onOpen }: { readonly from: Date; readonly events: CalendarEvent[]; readonly onOpen: (event: CalendarEvent) => void }) {
  const { t, locale } = useTexts();
  const colors = useColors();
  const colorsOf = useEventColors();
  const refreshing = useData((state) => state.refreshing && state.loaded);
  const days = useMemo(
    () =>
      Array.from({ length: LIST_DAYS }, (_, index) => addDays(from, index))
        .map((day) => ({ day, events: eventsOfDay(events, day) }))
        .filter((entry) => entry.events.length > 0),
    [from, events],
  );
  return (
    <FlatList
      data={days}
      keyExtractor={({ day }) => dayKey(day)}
      contentContainerClassName="gap-5 px-4 py-4"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.inkSoft} colors={[colors.action]} progressBackgroundColor={colors.surface} />}
      ListEmptyComponent={<Txt className="py-10 text-center text-ink-soft">{t('mobile.nothingPlanned', { count: LIST_DAYS })}</Txt>}
      renderItem={({ item }) => (
        <View className="gap-1.5">
          <Txt accessibilityRole="header" className="text-sm font-medium text-ink-soft">
            {isToday(item.day) ? `${t('common.today')}, ` : ''}{format(item.day, 'EEEE, d. LLLL', { locale })}
          </Txt>
          {item.events.map((event) => {
            const { bar, wash } = colorsOf(event);
            return (
              <Pressable
                key={event.id}
                accessibilityRole="button"
                onPress={() => onOpen(event)}
                style={{ borderLeftColor: bar, backgroundColor: wash }}
                className="min-h-14 justify-center rounded-block border-l-4 px-3 py-2 active:opacity-70"
              >
                <Txt numberOfLines={2} className="font-medium">{event.title}</Txt>
                <Txt numberOfLines={1} className="text-sm text-ink-soft">
                  {[isWholeDayOn(event, item.day) ? t('calendar.allDay') : timeOf(event), event.location].filter(Boolean).join(', ')}
                </Txt>
              </Pressable>
            );
          })}
        </View>
      )}
    />
  );
}
