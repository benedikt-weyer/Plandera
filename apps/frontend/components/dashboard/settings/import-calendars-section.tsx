'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CalendarPlus, CheckCircle, Undo2, Upload } from 'lucide-react';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getBackend } from '@/utils/api/backend-interface';
import { getDecryptedBackend } from '@/utils/api/decrypted-backend';
import { useLanguage, useTranslation } from '@/utils/context/LanguageContext';
import {
  isWritableCalendar, loadLastImport, planImport, runImport, saveLastImport, startRecord, undoImport,
  type ImportPlan, type ImportRecord, type PlannedSource,
} from '@/utils/import/calendar-import';
import { readImportFile } from '@/utils/import/import-files';
import { guessFields, readTableTodos, type ImportTable, type TableChoice } from '@/utils/import/table';
import type { ImportIssue, ImportIssueKind, ImportSource } from '@/utils/import/types';
import { ImportTableForm } from './import-table-form';

const PROVIDERS = ['google', 'apple', 'outlook', 'proton', 'tuta', 'nextcloud', 'googleTasks', 'todoist', 'ticktick', 'other'] as const;
const NEW = 'new';
const SKIP = 'skip';
/** Titles listed for each kind of problem. */
const SHOWN_TITLES = 5;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Brings calendars and to-dos over from other apps, from their export files. */
export function ImportCalendarsSection() {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const fileInput = useRef<HTMLInputElement>(null);
  const [userId, setUserId] = useState<string | null>(null);
  /** Files whose columns the user has to name before there is a plan. */
  const [open, setOpen] = useState<{ sources: ImportSource[]; tables: { table: ImportTable; choice: TableChoice }[] } | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [calendars, setCalendars] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  /** Where each source goes: the id of a calendar (or project, for lists), NEW or SKIP. */
  const [targets, setTargets] = useState<string[]>([]);
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [busy, setBusy] = useState<'reading' | 'importing' | 'undoing' | null>(null);
  const [done, setDone] = useState(0);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastImport, setLastImport] = useState<ImportRecord | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);

  useEffect(() => {
    void getBackend().auth.getSession().then(({ data }) => {
      const id = data.session?.user.id;
      if (id) {
        setUserId(id);
        setLastImport(loadLastImport(id));
      }
    });
  }, []);

  const remember = (record: ImportRecord | null) => {
    setLastImport(record);
    if (userId) {
      saveLastImport(userId, record);
    }
  };

  const makePlan = async (sources: ImportSource[]) => {
    const backend = getDecryptedBackend();
    const [newPlan, allCalendars, allProjects] = await Promise.all([
      planImport(sources, backend), backend.calendars.getAll(), backend.projects.getAll({ all: true }),
    ]);
    const writable = allCalendars.data.filter(isWritableCalendar);
    setCalendars(writable);
    setProjects(allProjects.data);
    setTargets(newPlan.sources.map(({ isCalendar, knownCalendarId, knownProjectId }) =>
      (isCalendar ? writable.find(({ id }) => id === knownCalendarId)?.id : knownProjectId) ?? NEW));
    setPlan(newPlan);
  };

  const tableSources = open?.tables.flatMap(({ table, choice }) => readTableTodos(table, choice, language)) ?? [];

  const handleColumns = async () => {
    if (!open) {
      return;
    }
    setBusy('reading');
    try {
      await makePlan([...open.sources, ...tableSources]);
      setOpen(null);
    } catch (error) {
      setMessage({ ok: false, text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    setBusy('reading');
    setMessage(null);
    setPlan(null);
    setOpen(null);
    try {
      const tables: ImportTable[] = [];
      const read: ImportSource[] = [];
      const failed: string[] = [];
      for (const file of files) {
        const found = await readImportFile(file).catch((error) => {
          console.error('Reading an export file failed:', error);
          return { sources: [], tables: [] };
        });
        read.push(...found.sources);
        tables.push(...found.tables);
        if (found.sources.length + found.tables.length === 0) {
          failed.push(file.name);
        }
      }
      setUnreadable(failed);
      if (tables.length > 0) {
        setOpen({
          sources: read,
          tables: tables.map((table) => ({
            table,
            choice: { fields: guessFields(table.columns), monthFirst: navigator.language === 'en-US' },
          })),
        });
      } else if (read.length > 0) {
        await makePlan(read);
      }
    } catch (error) {
      setMessage({ ok: false, text: messageOf(error) });
    } finally {
      setBusy(null);
      if (fileInput.current) {
        // So the same file can be chosen again.
        fileInput.current.value = '';
      }
    }
  };

  const countOf = (planned: PlannedSource) =>
    planned.events.length + planned.openTodos.length + (includeCompleted ? planned.completedTodos.length : 0);
  const chosen = plan?.sources.filter((_, index) => targets[index] !== SKIP) ?? [];
  const total = chosen.reduce((sum, planned) => sum + countOf(planned), 0);
  const hasCompleted = chosen.some(({ completedTodos }) => completedTodos.length > 0);

  const handleImport = async () => {
    if (!plan) {
      return;
    }
    const record = startRecord(lastImport);
    const before = { events: record.events.length, tasks: record.tasks.length };
    const added = () => ({ events: record.events.length - before.events, tasks: record.tasks.length - before.tasks });
    setBusy('importing');
    setDone(0);
    setMessage(null);
    try {
      const choices = plan.sources.flatMap((planned, index) => {
        if (targets[index] === SKIP) {
          return [];
        }
        const target = targets[index] === NEW ? undefined : targets[index];
        return [planned.isCalendar
          ? { planned, calendarId: target, projectId: planned.knownProjectId }
          : { planned, projectId: target }];
      });
      await runImport(plan, choices, getDecryptedBackend(), record, {
        untitled: t('calendarImport.untitled'),
        includeCompleted,
        onProgress: setDone,
      });
      setMessage({
        ok: true,
        text: t('calendarImport.done', added()),
      });
    } catch (error) {
      console.error('Importing calendars failed:', error);
      record.incomplete = true;
      const { events, tasks } = added();
      setMessage({
        ok: false,
        text: t('calendarImport.stopped', { done: events + tasks, total, error: messageOf(error) }),
      });
    } finally {
      if (record.calendars.length + record.projects.length + record.events.length + record.tasks.length > 0) {
        remember(record);
      }
      setPlan(null);
      setBusy(null);
    }
  };

  const handleUndo = async () => {
    if (!lastImport) {
      return;
    }
    setConfirmUndo(false);
    setBusy('undoing');
    setMessage(null);
    try {
      const failed = await undoImport(lastImport, getDecryptedBackend());
      if (failed > 0) {
        setMessage({ ok: false, text: t('calendarImport.undoIncomplete', { count: failed }) });
      } else {
        remember(null);
        setMessage({ ok: true, text: t('calendarImport.undone') });
      }
    } catch (error) {
      console.error('Undoing the import failed:', error);
      setMessage({ ok: false, text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold mb-2">{t('calendarImport.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('calendarImport.description')}</p>
      </div>

      <details className="rounded-lg border p-4 text-sm">
        <summary className="cursor-pointer font-medium">{t('calendarImport.howToExport')}</summary>
        <dl className="mt-3 space-y-3">
          {PROVIDERS.map((provider) => (
            <div key={provider}>
              <dt className="font-medium">{t(`calendarImport.providers.${provider}.name`)}</dt>
              <dd className="text-muted-foreground">{t(`calendarImport.providers.${provider}.steps`)}</dd>
            </div>
          ))}
        </dl>
      </details>

      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".ics,.ical,.icalendar,.csv,.json,.zip,text/calendar,text/csv,application/json,application/zip"
        className="hidden"
        data-testid="import-files"
        aria-label={t('calendarImport.chooseFiles')}
        onChange={(event) => void handleFiles([...(event.target.files ?? [])])}
      />
      <Button variant="outline" disabled={busy !== null} onClick={() => fileInput.current?.click()}>
        <Upload className="h-4 w-4 mr-2" />
        {busy === 'reading' ? t('calendarImport.reading') : t('calendarImport.chooseFiles')}
      </Button>

      {unreadable.length > 0 && (
        <p role="alert" className="text-sm text-red-600">
          {t('calendarImport.unreadableFiles', { files: unreadable.join(', ') })}
        </p>
      )}

      {open && (
        <div className="space-y-4">
          {open.tables.map(({ table, choice }, index) => (
            <ImportTableForm
              key={index}
              table={table}
              choice={choice}
              onChange={(changed) => setOpen({
                ...open,
                tables: open.tables.map((entry, i) => (i === index ? { table, choice: changed } : entry)),
              })}
            />
          ))}
          <Button
            disabled={busy !== null || open.sources.length + tableSources.length === 0}
            onClick={() => void handleColumns()}
          >
            {t('common.continue')}
          </Button>
        </div>
      )}

      {plan && (
        <div className="space-y-4 rounded-lg border p-4">
          {plan.sources.map((planned, index) => (
            <div key={index} className="space-y-2 border-b pb-4 last:border-b-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium">{[planned.folder, planned.name].filter(Boolean).join(' / ')}</h3>
                  <p className="text-sm text-muted-foreground">
                    {t(planned.isCalendar ? 'calendarImport.found' : 'calendarImport.foundTodos', {
                      events: planned.events.length,
                      tasks: planned.openTodos.length + (includeCompleted ? planned.completedTodos.length : 0),
                    })}
                    {planned.known > 0 && ` ${t('calendarImport.known', { count: planned.known })}`}
                  </p>
                </div>
                <Select
                  value={targets[index]}
                  disabled={busy !== null}
                  onValueChange={(value) => setTargets(targets.map((target, i) => (i === index ? value : target)))}
                >
                  <SelectTrigger className="w-64" aria-label={t('calendarImport.target', { name: planned.name })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NEW}>{t(planned.isCalendar ? 'calendarImport.newCalendar' : 'calendarImport.newProject')}</SelectItem>
                    {(planned.isCalendar ? calendars : projects).map(({ id, name }) => (
                      <SelectItem key={id} value={id}>{t('calendarImport.intoCalendar', { name })}</SelectItem>
                    ))}
                    <SelectItem value={SKIP}>{t('calendarImport.skip')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {countOf(planned) > 0 && <Issues issues={planned.issues} />}
            </div>
          ))}

          {hasCompleted && (
            <div className="flex items-center gap-2">
              <Checkbox
                id="import-completed"
                checked={includeCompleted}
                disabled={busy !== null}
                onCheckedChange={(checked) => setIncludeCompleted(checked === true)}
              />
              <Label htmlFor="import-completed">{t('calendarImport.includeCompleted')}</Label>
            </div>
          )}

          <Button disabled={busy !== null || total === 0} onClick={() => void handleImport()}>
            <CalendarPlus className="h-4 w-4 mr-2" />
            {busy === 'importing'
              ? t('calendarImport.importing', { done, total })
              : total === 0
                ? t('calendarImport.nothingNew')
                : t('calendarImport.import', { count: total })}
          </Button>
        </div>
      )}

      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`flex items-start gap-2 text-sm ${message.ok ? 'text-green-700' : 'text-red-600'}`}>
          {message.ok
            ? <CheckCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            : <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />}
          {message.text}
        </p>
      )}

      {lastImport && busy !== 'importing' && (
        <AlertDialog open={confirmUndo} onOpenChange={setConfirmUndo}>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy !== null}>
              <Undo2 className="h-4 w-4 mr-2" />
              {busy === 'undoing'
                ? t('calendarImport.undoing')
                : t('calendarImport.undo', { date: new Date(lastImport.at).toLocaleString() })}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('calendarImport.undoTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('calendarImport.undoDescription', { events: lastImport.events.length, tasks: lastImport.tasks.length })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <Button variant="destructive" onClick={() => void handleUndo()}>{t('calendarImport.undoConfirm')}</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/** What could not be taken over as it was, by kind. */
function Issues({ issues }: { issues: ImportIssue[] }) {
  const { t } = useTranslation();
  const byKind = new Map<ImportIssueKind, string[]>();
  for (const { kind, title } of issues) {
    byKind.set(kind, [...(byKind.get(kind) ?? []), title || t('calendarImport.untitled')]);
  }
  if (byKind.size === 0) {
    return null;
  }
  return (
    <ul className="space-y-1 text-sm text-amber-700">
      {[...byKind].map(([kind, titles]) => (
        <li key={kind} className="flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <span>
            {t(`calendarImport.issues.${kind}`)} {titles.slice(0, SHOWN_TITLES).join(', ')}
            {titles.length > SHOWN_TITLES && ` ${t('calendarImport.andMore', { count: titles.length - SHOWN_TITLES })}`}
          </span>
        </li>
      ))}
    </ul>
  );
}
