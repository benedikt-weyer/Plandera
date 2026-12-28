'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { ReminderSelect } from '@/components/reminder-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useInstallWay } from '@/stores/install-store';
import { useReminderSettings, useSettingsStore } from '@/stores/settings-store';
import { useTranslation } from '@/utils/context/LanguageContext';
import { allowNotifications, notificationState, showNotification, type NotificationState } from '@/utils/reminders/notifications';
import type { ReminderSettings } from '@/utils/reminders/reminders';

export function RemindersSection() {
  const settings = useReminderSettings();
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const loading = useSettingsStore((state) => state.loading);
  const { t } = useTranslation();
  const installWay = useInstallWay();
  const [notifications, setNotifications] = useState<NotificationState>('default');

  useEffect(() => setNotifications(notificationState()), []);

  const save = async (change: Partial<ReminderSettings>) => {
    try {
      await updateSettings({ reminders: { ...settings, ...change } });
      toast.success(t('settings.settingUpdated'));
    } catch (error) {
      toast.error(t('settings.failedToUpdate'));
      console.error('Failed to update reminders:', error);
    }
  };

  const sendTest = async () => {
    if (!(await showNotification(t('reminders.testTitle'), t('reminders.testBody'), 'test'))) {
      toast.error(t('reminders.testFailed'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('reminders.title')}</CardTitle>
        <CardDescription>{t('reminders.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="reminders-enabled">{t('reminders.enabled')}</Label>
          <Switch
            id="reminders-enabled"
            checked={settings.enabled}
            onCheckedChange={(enabled) => save({ enabled })}
            disabled={loading}
          />
        </div>

        {settings.enabled && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label>{t('reminders.onThisDevice')}</Label>
                <p className="max-w-prose text-sm text-muted-foreground">{t(`reminders.state.${notifications === 'unsupported' && installWay === 'ios' ? 'installFirst' : notifications}`)}</p>
              </div>
              {notifications === 'default' && (
                <Button onClick={async () => setNotifications(await allowNotifications())}>{t('reminders.allow')}</Button>
              )}
              {notifications === 'granted' && (
                <Button variant="outline" onClick={sendTest}>{t('reminders.test')}</Button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="reminders-events">{t('reminders.beforeEvents')}</Label>
                <p className="text-sm text-muted-foreground">{t('reminders.beforeEventsDesc')}</p>
              </div>
              <ReminderSelect
                id="reminders-events"
                className="w-56"
                value={settings.beforeEvents}
                onChange={(beforeEvents) => save({ beforeEvents: beforeEvents ?? 'none' })}
                disabled={loading}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="reminders-tasks">{t('reminders.tasks')}</Label>
                <p className="text-sm text-muted-foreground">{t('reminders.tasksDesc')}</p>
              </div>
              <Switch
                id="reminders-tasks"
                checked={settings.tasks}
                onCheckedChange={(tasks) => save({ tasks })}
                disabled={loading}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="reminders-day-time">{t('reminders.dayTime')}</Label>
                <p className="text-sm text-muted-foreground">{t('reminders.dayTimeDesc')}</p>
              </div>
              <Input
                id="reminders-day-time"
                type="time"
                className="w-32"
                key={settings.dayTime}
                defaultValue={settings.dayTime}
                onBlur={({ target }) => {
                  if (target.value && target.value !== settings.dayTime) void save({ dayTime: target.value });
                }}
                disabled={loading}
              />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
