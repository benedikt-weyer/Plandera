import { format } from 'date-fns';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useReminderSettings, useSettingsStore, useWeekStartDay } from '@/stores/settings-store';
import type { RecoveryStatus, UserSettingsDecrypted } from '@/utils/api/types';
import { buildHandoverUrl, sealCryptKey } from '@/utils/auth/handover';
import { MIN_PASSWORD_LENGTH, newPasswordProblem, passwordErrorText } from '@/utils/auth/password';
import { cryptKeyToHex, getStoredCryptKey } from '@/utils/cryptography/encryption';
import { recoveryKeyToWords } from '@/utils/cryptography/recovery-phrase';
import type { ReminderSettings } from '@/utils/reminders/reminders';

import { Choice } from '../components/choose';
import { DateTimeField } from '../components/date-time';
import { attempt } from '../components/errors';
import { RecoverySetup, RecoveryWords } from '../components/recovery-setup';
import { ReminderChoiceField } from '../components/reminder-choice';
import { OfflineLine, useOfflineStatus } from '../components/status';
import { Button, Field, LinkRow, Message, Page, PasswordField, Section, Toggle, Txt } from '../components/ui';
import { useSession } from '../data/session';
import { refresh, reopenData, showCalendar, useData } from '../data/store';
import { changeLanguage, LANGUAGES, useTexts } from '../i18n/language';
import { reminderPermission, sendTestReminder, type ReminderPermission } from '../notifications/reminders';
import { backend } from '../platform/backend';
import { storedServer } from '../platform/servers';
import { changeTheme, THEME_CHOICES, useThemeChoice } from '../theme/theme';

const updateSettings = (changes: Partial<UserSettingsDecrypted>) =>
  attempt(() => useSettingsStore.getState().updateSettings(changes));

async function openAccountPages(): Promise<void> {
  const { accountUrl } = storedServer();
  if (!accountUrl) return;
  try {
    const sealed = await sealCryptKey(cryptKeyToHex(getStoredCryptKey()!));
    const { code } = await backend.auth.createHandover!(sealed.payload);
    await Linking.openURL(buildHandoverUrl(accountUrl, code, sealed.key));
  } catch {
    await Linking.openURL(`${accountUrl}/login`);
  }
}

export function SettingsScreen() {
  const { t, language } = useTexts();
  const router = useRouter();
  const email = useSession((state) => state.email);
  const { calendars } = useData();
  const { choice: theme } = useThemeChoice();
  const weekStartsOn = useWeekStartDay();
  const { pendingChanges } = useOfflineStatus();
  const server = storedServer();
  const [signingOut, setSigningOut] = useState(false);
  const names = { de: 'Deutsch', en: 'English', es: 'Español' };

  const signOut = () => {
    const leave = async () => {
      setSigningOut(true);
      await backend.auth.signOut();
      setSigningOut(false);
    };
    Alert.alert(t('mobile.signOutQuestion'), t(pendingChanges > 0 ? 'mobile.signOutLosesChanges' : 'mobile.signOutHint', { count: pendingChanges }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('auth.signOut'), style: 'destructive', onPress: () => void leave() },
    ]);
  };

  const deleteAccount = () => {
    if (server.accountUrl) {
      void openAccountPages();
      return;
    }
    Alert.alert(t('settings.deleteAccount'), `${t('settings.deleteAccountDesc')} ${t('settings.cannotBeUndone')}`, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.deleteAccount'),
        style: 'destructive',
        onPress: () => void backend.auth.deleteAccount!().then(({ error }) => error && Alert.alert(t('settings.failedToDeleteAccount'))),
      },
    ]);
  };

  const legal = (path: string) => () => void Linking.openURL(`${server.accountUrl}/${path}?lang=${language === 'de' ? 'de' : 'en'}`);

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <View className="min-h-14 justify-center px-4">
        <Txt accessibilityRole="header" className="text-xl font-medium">{t('settings.settings')}</Txt>
      </View>
      <OfflineLine />
      <ScrollView contentContainerClassName="w-full max-w-xl gap-4 self-center px-4 pb-10 pt-2">
        <Section title={t('mobile.account')} hint={email ?? undefined}>
          <LinkRow label={t('password.change')} onPress={() => router.push('/settings/password')} />
          <LinkRow label={t('recovery.title')} onPress={() => router.push('/settings/recovery')} />
          {server.accountUrl && <LinkRow label={t('auth.accountAndBilling')} icon="open-outline" onPress={() => void openAccountPages()} />}
          <Button kind="quiet" label={t('auth.signOut')} busy={signingOut} onPress={signOut} />
        </Section>

        <Section title={t('reminders.title')}>
          <LinkRow label={t('mobile.reminderSettings')} onPress={() => router.push('/settings/reminders')} />
        </Section>

        <Section title={t('calendar.myCalendars')}>
          {calendars.map((calendar) => (
            <Toggle
              key={calendar.id}
              label={calendar.name}
              hint={calendar.type === 'ics' ? t('mobile.subscribed') : undefined}
              value={calendar.is_visible}
              onChange={(isVisible) => void attempt(() => showCalendar(calendar.id, isVisible))}
            />
          ))}
        </Section>

        <Section title={t('mobile.appearance')}>
          <Choice
            label={t('settings.language')}
            options={LANGUAGES.map((value) => ({ value, label: names[value] }))}
            value={language}
            onChange={(value) => {
              changeLanguage(value);
              void updateSettings({ language: value });
            }}
          />
          <Choice label={t('mobile.theme')} options={THEME_CHOICES.map((value) => ({ value, label: t(`mobile.themes.${value}`) }))} value={theme} onChange={changeTheme} />
          <Toggle label={t('settings.weekStartsMonday')} value={weekStartsOn === 1} onChange={(isMonday) => void updateSettings({ weekStartsOn: isMonday ? 1 : 0 })} />
        </Section>

        <SyncSection />

        <Section title={t('mobile.about')}>
          <Txt className="text-sm text-ink-soft">
            {t('mobile.version', { version: Constants.expoConfig?.version ?? '' })}, {server.appUrl.replace(/^https?:\/\//, '')}
          </Txt>
          {server.accountUrl && <LinkRow label={t('legal.notice')} icon="open-outline" onPress={legal('legal-notice')} />}
          {server.accountUrl && <LinkRow label={t('legal.privacy')} icon="open-outline" onPress={legal('privacy')} />}
          <Txt className="text-sm text-ink-soft">{t(server.accountUrl ? 'settings.deleteAccountOnAccountPages' : 'settings.deleteAccountDesc')}</Txt>
          <Button kind="alert" label={t('settings.deleteAccount')} onPress={deleteAccount} />
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

function SyncSection() {
  const { t, locale } = useTexts();
  const { isOnline, pendingChanges, lastSyncAt } = useOfflineStatus();
  const refreshing = useData((state) => state.refreshing);
  return (
    <Section title={t('settings.status')}>
      <Txt>
        {pendingChanges > 0 ? t('settings.statusPending', { count: pendingChanges }) : t(isOnline ? 'settings.statusSynced' : 'settings.statusOffline')}
      </Txt>
      <Txt className="text-sm text-ink-soft">
        {lastSyncAt ? t('settings.statusLastSynced', { time: format(new Date(lastSyncAt), 'PPp', { locale }) }) : t('settings.statusNeverSynced')}
      </Txt>
      <Button kind="quiet" icon="sync" label={t('settings.statusSyncNow')} busy={refreshing} onPress={() => void refresh()} />
    </Section>
  );
}

export function ReminderSettingsScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const settings = useReminderSettings();
  const [permission, setPermission] = useState<ReminderPermission | null>(null);
  const change = (changes: Partial<ReminderSettings>) => void updateSettings({ reminders: { ...settings, ...changes } });

  const check = useCallback((ask = false) => reminderPermission(ask).then(setPermission, () => setPermission('denied')), []);
  useEffect(() => {
    void check();
    // The permission may have changed in the phone's settings in the meantime
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && void check());
    return () => subscription.remove();
  }, [check]);

  const [hours, minutes] = settings.dayTime.split(':').map(Number);
  const dayTime = new Date();
  dayTime.setHours(hours, minutes, 0, 0);

  return (
    <Page title={t('reminders.title')} onBack={() => router.back()} backLabel={t('common.back')}>
      <Txt className="text-ink-soft">{t('mobile.remindersHint')}</Txt>
      <Section title={t('reminders.onThisDevice')}>
        {permission && <Txt className="text-sm text-ink-soft">{t(`mobile.permission.${permission}`)}</Txt>}
        {permission === 'granted' && <Button kind="quiet" label={t('reminders.test')} onPress={() => void attempt(sendTestReminder)} />}
        {permission === 'askable' && <Button label={t('reminders.allow')} onPress={() => void check(true)} />}
        {permission === 'denied' && <Button kind="quiet" icon="open-outline" label={t('mobile.phoneSettings')} onPress={() => void Linking.openSettings()} />}
      </Section>
      <Section title={t('mobile.when')}>
        <Toggle label={t('reminders.enabled')} value={settings.enabled} onChange={(enabled) => change({ enabled })} />
        {settings.enabled && (
          <>
            <ReminderChoiceField
              label={t('reminders.beforeEvents')}
              hint={t('reminders.beforeEventsDesc')}
              value={settings.beforeEvents}
              onChange={(choice) => change({ beforeEvents: choice ?? 'none' })}
            />
            <Toggle label={t('reminders.tasks')} hint={t('reminders.tasksDesc')} value={settings.tasks} onChange={(tasks) => change({ tasks })} />
            <Field label={t('reminders.dayTime')} hint={t('reminders.dayTimeDesc')}>
              <DateTimeField mode="time" label={t('reminders.dayTime')} value={dayTime} onChange={(time) => change({ dayTime: format(time, 'HH:mm') })} />
            </Field>
          </>
        )}
      </Section>
    </Page>
  );
}

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50));

export function PasswordScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeated, setRepeated] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const problem = newPasswordProblem(t, next, repeated);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    await nextFrame();
    const result = await backend.auth
      .updatePassword({ currentPassword: current, password: next })
      .catch((reason: Error) => ({ error: reason.message }));
    setBusy(false);
    if (result.error) {
      setError(passwordErrorText(t, result.error));
      return;
    }
    reopenData();
    router.back();
    Alert.alert(t('password.changed'));
  };

  return (
    <Page title={t('password.change')} onBack={() => router.back()} backLabel={t('common.back')}>
      <Txt className="text-ink-soft">{t('password.description')}</Txt>
      <PasswordField label={t('password.current')} value={current} onChangeText={setCurrent} />
      <PasswordField isNew label={t('recovery.newPassword')} hint={t('password.minLength', { count: MIN_PASSWORD_LENGTH })} value={next} onChangeText={setNext} />
      <PasswordField isNew label={t('recovery.repeatPassword')} value={repeated} onChangeText={setRepeated} />
      {error && <Message kind="alert">{error}</Message>}
      <Button label={t(busy ? 'password.changing' : 'password.change')} busy={busy} disabled={!current || !next || !repeated} onPress={() => void submit()} />
      <Txt className="text-sm text-ink-soft">{t('password.exportHint')}</Txt>
    </Page>
  );
}

type RecoveryStep = 'show' | 'create' | 'remove';

export function RecoveryScreen() {
  const { t, locale } = useTexts();
  const router = useRouter();
  /** Undefined while it is being looked up. */
  const [status, setStatus] = useState<RecoveryStatus | null | undefined>(undefined);
  const [step, setStep] = useState<RecoveryStep | null>(null);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [words, setWords] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    backend.auth.getRecoveryStatus!().then(setStatus, () => setError(t('mobile.noConnection')));
  }, [t]);
  useEffect(load, [load]);

  const start = (next: RecoveryStep | null) => {
    setStep(next);
    setPassword('');
    setConfirmed(null);
    setWords(null);
    setError(null);
  };

  const finish = () => {
    start(null);
    load();
  };

  const submit = async () => {
    if (step === 'create') {
      setConfirmed(password); // Checked when the phrase is saved
      return;
    }
    setBusy(true);
    setError(null);
    await nextFrame();
    try {
      if (step === 'show') {
        const { recoveryKey, error: problem } = await backend.auth.revealRecoveryKey!(password);
        if (recoveryKey) setWords(recoveryKeyToWords(recoveryKey));
        else setError(passwordErrorText(t, problem ?? t('recovery.saveFailed')));
      } else {
        const { error: problem } = await backend.auth.removeRecoveryKey!(password);
        if (problem) setError(passwordErrorText(t, problem));
        else finish();
      }
    } catch (reason) {
      setError(passwordErrorText(t, reason instanceof Error ? reason.message : String(reason)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={t('recovery.title')} onBack={() => (step ? start(null) : router.back())} backLabel={t('common.back')}>
      <Txt className="text-ink-soft">{t('recovery.description')}</Txt>
      {step === null && (
        <>
          {status !== undefined && (
            <Txt>{status ? t('recovery.since', { date: format(new Date(status.createdAt), 'PPP', { locale }) }) : t('recovery.none')}</Txt>
          )}
          {status && <Button label={t('recovery.show')} onPress={() => start('show')} />}
          {status !== undefined && <Button kind={status ? 'quiet' : 'action'} label={t(status ? 'recovery.replace' : 'recovery.create')} onPress={() => start('create')} />}
          {status && <Button kind="alert" label={t('recovery.remove')} onPress={() => start('remove')} />}
        </>
      )}
      {step !== null && words === null && confirmed === null && (
        <>
          {step === 'create' && status && <Message>{t('recovery.replaceHint')}</Message>}
          {step === 'remove' && <Message kind="caution">{t('recovery.removeHint')}</Message>}
          <PasswordField label={t('recovery.enterPassword')} value={password} onChangeText={setPassword} />
          <Button kind={step === 'remove' ? 'alert' : 'action'} label={t(step === 'remove' ? 'recovery.remove' : 'common.continue')} busy={busy} disabled={!password} onPress={() => void submit()} />
        </>
      )}
      {words && <RecoveryWords words={words} />}
      {confirmed !== null && <RecoverySetup password={confirmed} onDone={finish} />}
      {error && <Message kind="alert">{error}</Message>}
    </Page>
  );
}
