import { format } from 'date-fns';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { changesToTask, dueDay } from '@/utils/can-do-list/task-changes';
import { formatDurationInput } from '@/utils/can-do-list/duration-input-parser';

import { Choice, ChoiceSheet } from '../components/choose';
import { DateTimeField } from '../components/date-time';
import { attempt } from '../components/errors';
import { Button, Field, Message, Page, TextField, Toggle } from '../components/ui';
import { dayFromKey } from '../data/days';
import { addTask, changeTask, removeTask, subtasksOf, useData } from '../data/store';
import { useTexts } from '../i18n/language';

const DURATIONS = [5, 10, 15, 30, 45, 60, 90, 120, 180, 240, 480];
const LEVELS = [2, 4, 6, 8, 10];

export function TaskScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, projects } = useData();
  const [task] = useState(() => tasks.find((item) => item.id === id) ?? null);
  const [form, setForm] = useState(() => ({
    content: task?.content ?? '',
    description: task?.description ?? '',
    projectId: task?.project_id ?? '',
    dueDate: dueDay(task?.due_date),
    duration: task?.duration_minutes ?? 0,
    impact: task?.impact ?? 0,
    urgency: task?.urgency ?? 0,
    myDay: task?.my_day ?? false,
  }));
  const [subtask, setSubtask] = useState('');
  const [busy, setBusy] = useState(false);
  const [asksDelete, setAsksDelete] = useState(false);
  const change = (changes: Partial<typeof form>) => setForm((current) => ({ ...current, ...changes }));
  const back = () => router.back();

  if (!task) {
    return (
      <Page title={t('tasks.editTask')} onBack={back} backIcon="close" backLabel={t('common.close')}>
        <Message>{t('mobile.taskGone')}</Message>
      </Page>
    );
  }

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    const worked = await attempt(action);
    setBusy(false);
    if (worked) back();
  };

  const save = () =>
    void run(async () => {
      const changes = changesToTask(task, {
        content: form.content,
        description: form.description,
        projectId: form.projectId,
        dueDate: form.dueDate,
        estimatedDuration: form.duration ? String(form.duration) : '',
        impact: form.impact || undefined,
        urgency: form.urgency || undefined,
        myDay: form.myDay,
        // Not offered here, so they stay as they are
        blockedBy: task.blocked_by,
        parentTaskId: task.parent_task_id,
        fromDate: task.allowed_from_date,
        weekdays: task.allowed_weekdays,
        timeStart: task.allowed_time_start,
        timeEnd: task.allowed_time_end,
      });
      if (Object.keys(changes).length > 0) await changeTask(task.id, changes);
      if (subtask.trim()) await addTask({ content: subtask.trim(), parent_task_id: task.id, project_id: form.projectId || undefined });
    });

  const levels = (current: number) => [
    { value: 0, label: t('mobile.notSet') },
    ...[...new Set([...LEVELS, ...(current ? [current] : [])])].sort((a, b) => a - b).map((value) => ({ value, label: t('mobile.outOfTen', { value }) })),
  ];
  const durations = [...new Set([...DURATIONS, ...(task.duration_minutes ? [task.duration_minutes] : [])])].sort((a, b) => a - b);

  return (
    <Page
      title={t('tasks.editTask')}
      onBack={back}
      backIcon="close"
      backLabel={t('common.cancel')}
      action={<Button label={t('common.save')} busy={busy} disabled={!form.content.trim()} onPress={save} className="mr-2" />}
    >
      <TextField label={t('mobile.taskName')} value={form.content} onChangeText={(content) => change({ content })} multiline />
      <Toggle label={t('tasks.myDay')} value={form.myDay} onChange={(myDay) => change({ myDay })} />
      <Field label={t('tasks.dueDate')}>
        <DateTimeField
          mode="date"
          label={t('tasks.dueDate')}
          value={form.dueDate ? dayFromKey(form.dueDate) : null}
          placeholder={t('mobile.noDate')}
          onChange={(day) => change({ dueDate: format(day, 'yyyy-MM-dd') })}
        />
        {form.dueDate !== '' && <Button kind="link" label={t('mobile.removeDate')} onPress={() => change({ dueDate: '' })} />}
      </Field>
      <Choice
        label={t('tasks.project')}
        options={[{ value: '', label: t('sidebar.inbox') }, ...projects.map((project) => ({ value: project.id, label: project.name, color: project.color }))]}
        value={form.projectId}
        onChange={(projectId) => change({ projectId })}
      />
      <Choice
        label={t('tasks.estimatedDuration')}
        options={[{ value: 0, label: t('mobile.notSet') }, ...durations.map((value) => ({ value, label: formatDurationInput(value) }))]}
        value={form.duration}
        onChange={(duration) => change({ duration })}
      />
      <Choice label={t('tasks.impact')} options={levels(form.impact)} value={form.impact} onChange={(impact) => change({ impact })} />
      <Choice label={t('tasks.urgency')} options={levels(form.urgency)} value={form.urgency} onChange={(urgency) => change({ urgency })} />
      <TextField label={t('calendar.eventDescription')} value={form.description} onChangeText={(description) => change({ description })} multiline textAlignVertical="top" className="min-h-24" />
      <TextField label={t('tasks.addSubtask')} value={subtask} onChangeText={setSubtask} />
      <Button kind="alert" icon="trash-outline" label={t('tasks.deleteTask')} disabled={busy} onPress={() => setAsksDelete(true)} />
      <ChoiceSheet
        title={subtasksOf(task.id, tasks).length > 0 ? t('mobile.deleteTaskWithSubtasks') : t('mobile.deleteTaskQuestion')}
        visible={asksDelete}
        onClose={() => setAsksDelete(false)}
        onChoose={() => void run(() => removeTask(task.id))}
        options={[{ value: 'delete', label: t('tasks.deleteTask'), isAlert: true }]}
      />
    </Page>
  );
}
