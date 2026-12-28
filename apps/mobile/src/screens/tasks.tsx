import Ionicons from '@expo/vector-icons/Ionicons';
import { isBefore, startOfDay } from 'date-fns';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { CanDoItemDecrypted } from '@/utils/api/types';
import { formatDueDate } from '@/utils/can-do-list/due-date-utils';
import { formatDurationInput } from '@/utils/can-do-list/duration-input-parser';
import { calculatePriority } from '@/utils/can-do-list/priority-utils';
import { getRecommendedTasks } from '@/utils/can-do-list/recommendation-utils';

import { attempt } from '../components/errors';
import { LoadingLine, OfflineLine, PlanLine } from '../components/status';
import { IconButton, Txt } from '../components/ui';
import { addTask, completeTask, refresh, useData } from '../data/store';
import { useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';

/** `project:<id>` for a project; the others go across projects. */
type ListView = 'my-day' | 'recommended' | 'all' | 'inbox' | `project:${string}`;

interface Row {
  task: CanDoItemDecrypted;
  depth: number;
}

/** Sub-tasks right below their parent, as far as the parent is in the list. */
function asTree(tasks: CanDoItemDecrypted[]): Row[] {
  const ids = new Set(tasks.map((task) => task.id));
  const children = new Map<string, CanDoItemDecrypted[]>();
  const roots: CanDoItemDecrypted[] = [];
  for (const task of tasks) {
    const parent = task.parent_task_id;
    if (parent && ids.has(parent)) children.set(parent, [...(children.get(parent) ?? []), task]);
    else roots.push(task);
  }
  const rows: Row[] = [];
  const add = (task: CanDoItemDecrypted, depth: number) => {
    rows.push({ task, depth });
    children.get(task.id)?.forEach((child) => add(child, depth + 1));
  };
  roots.forEach((task) => add(task, 0));
  return rows;
}

export function TasksScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const colors = useColors();
  const { tasks, projects, loaded, refreshing } = useData();
  const [view, setView] = useState<ListView>(() => (localStorage.getItem('tasks_view') as ListView | null) ?? 'all');
  const [showsDone, setShowsDone] = useState(false);
  const [text, setText] = useState('');

  const views = useMemo(
    () => [
      { value: 'my-day' as const, label: t('sidebar.myDay') },
      { value: 'recommended' as const, label: t('sidebar.recommended') },
      { value: 'all' as const, label: t('sidebar.allTasks') },
      { value: 'inbox' as const, label: t('sidebar.inbox') },
      ...projects.map((project) => ({ value: `project:${project.id}` as const, label: project.name, color: project.color })),
    ],
    [projects, t],
  );
  const shown = views.some(({ value }) => value === view) ? view : 'all';
  const projectId = shown.startsWith('project:') ? shown.slice('project:'.length) : undefined;

  const { open, done } = useMemo(() => {
    const inView = tasks.filter((task) => {
      if (shown === 'my-day') return task.my_day;
      if (shown === 'inbox') return !task.project_id;
      return projectId ? task.project_id === projectId : true;
    });
    const openTasks = inView.filter((task) => !task.completed);
    return {
      open: shown === 'recommended' ? getRecommendedTasks(tasks).map((task) => ({ task, depth: 0 })) : asTree(openTasks),
      done: shown === 'recommended' ? [] : inView.filter((task) => task.completed).map((task) => ({ task, depth: 0 })),
    };
  }, [tasks, shown, projectId]);

  const choose = (value: ListView) => {
    setView(value);
    localStorage.setItem('tasks_view', value);
  };

  const add = async () => {
    const content = text.trim();
    if (!content) return;
    setText('');
    if (!(await attempt(() => addTask({ content, project_id: projectId, my_day: shown === 'my-day' || undefined })))) setText(content);
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <View className="min-h-14 flex-row items-center px-4">
        <Txt accessibilityRole="header" className="flex-1 text-xl font-medium">{t('mobile.tasks')}</Txt>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="grow-0 border-b border-line" contentContainerClassName="gap-2 px-4 pb-3">
        {views.map((item) => {
          const isShown = item.value === shown;
          return (
            <Pressable
              key={item.value}
              accessibilityRole="button"
              accessibilityState={{ selected: isShown }}
              onPress={() => choose(item.value)}
              className={`min-h-11 flex-row items-center gap-2 rounded-block px-4 ${isShown ? 'bg-action' : 'bg-surface'}`}
            >
              {'color' in item && item.color && <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />}
              <Txt className={isShown ? 'font-medium text-on-action' : ''}>{item.label}</Txt>
            </Pressable>
          );
        })}
      </ScrollView>
      <LoadingLine />
      <OfflineLine />
      <PlanLine />
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          className="flex-1"
          data={showsDone ? [...open, ...done] : open}
          keyExtractor={({ task }) => task.id}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="pb-4"
          refreshControl={<RefreshControl refreshing={refreshing && loaded} onRefresh={() => void refresh()} tintColor={colors.inkSoft} colors={[colors.action]} progressBackgroundColor={colors.surface} />}
          ListEmptyComponent={<Txt className="px-6 py-10 text-center text-ink-soft">{loaded ? t('mobile.nothingToDo') : ''}</Txt>}
          renderItem={({ item }) => <TaskRow row={item} onOpen={() => router.push({ pathname: '/task', params: { id: item.task.id } })} />}
          ListFooterComponent={
            done.length > 0 ? (
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showsDone }} onPress={() => setShowsDone(!showsDone)} className="min-h-12 flex-row items-center gap-2 px-5">
                <Ionicons name={showsDone ? 'chevron-up' : 'chevron-down'} size={18} color={colors.inkSoft} />
                <Txt className="text-ink-soft">{t(showsDone ? 'mobile.hideDone' : 'mobile.showDone', { count: done.length })}</Txt>
              </Pressable>
            ) : null
          }
        />
        <View className="flex-row items-center gap-1 border-t border-line bg-surface py-1 pl-4 pr-1">
          <TextInput
            accessibilityLabel={t('mobile.newTask')}
            placeholder={t('mobile.newTask')}
            placeholderTextColor={colors.inkSoft}
            cursorColor={colors.ink}
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => void add()}
            submitBehavior="submit"
            returnKeyType="done"
            className="min-h-12 flex-1 font-sans text-base text-ink"
          />
          <IconButton name="arrow-up-circle" label={t('common.add')} onPress={() => void add()} color={text.trim() ? colors.ink : colors.line} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function TaskRow({ row: { task, depth }, onOpen }: { readonly row: Row; readonly onOpen: () => void }) {
  const { t, locale } = useTexts();
  const priority = calculatePriority(task.impact, task.urgency);
  const due = task.due_date ? new Date(task.due_date) : null;
  const isLate = due !== null && !task.completed && isBefore(due, startOfDay(new Date()));
  return (
    <View className="flex-row items-start pr-4" style={{ paddingLeft: 4 + depth * 24 }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: task.completed }}
        accessibilityLabel={task.content}
        onPress={() => void attempt(() => completeTask(task.id, !task.completed))}
        className="h-14 w-14 items-center justify-center"
      >
        {/* The blue disc: done */}
        <View className={`h-6 w-6 items-center justify-center rounded-full ${task.completed ? 'bg-done' : 'border-2 border-line-strong'}`}>
          {task.completed && <Ionicons name="checkmark" size={16} color="#ffffff" />}
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityHint={t('tasks.editTask')} onPress={onOpen} className="min-h-14 flex-1 justify-center border-b border-line py-2.5 active:opacity-60">
        <Txt numberOfLines={3} className={task.completed ? 'text-ink-soft line-through' : ''}>{task.content}</Txt>
        {(due || priority || task.duration_minutes) && (
          <View className="mt-0.5 flex-row flex-wrap gap-x-4">
            {due && <Txt className={`text-sm ${isLate ? 'text-alert' : 'text-ink-soft'}`}>{formatDueDate(due, t, locale)}</Txt>}
            {task.duration_minutes ? <Txt className="text-sm text-ink-soft">{formatDurationInput(task.duration_minutes)}</Txt> : null}
            {priority ? <Txt className="text-sm text-ink-soft">{t('mobile.priorityShort', { value: priority })}</Txt> : null}
          </View>
        )}
      </Pressable>
    </View>
  );
}
