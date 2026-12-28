import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NETWORK_ERROR_MESSAGE } from '@/utils/api/api-error';
import { MIN_PASSWORD_LENGTH, newPasswordProblem, passwordErrorText } from '@/utils/auth/password';
import { splitRecoveryPhrase, wordsToRecoveryKey, isRecoveryWord, suggestRecoveryWords, RECOVERY_PHRASE_WORDS } from '@/utils/cryptography/recovery-phrase';

import { Choice } from '../components/choose';
import { RecoverySetup } from '../components/recovery-setup';
import { Button, Field, Input, Message, Page, PasswordField, TextField, Txt } from '../components/ui';
import { offerPhrase, useSession } from '../data/session';
import { changeLanguage, LANGUAGES, useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';
import { backend, switchServer } from '../platform/backend';
import { findServer, PLANDERA_SERVER, serverOrigin, storedServer, type Server } from '../platform/servers';

/** Deriving the key keeps the phone busy for a moment: show that something happens first. */
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50));

const emailInput = {
  autoCapitalize: 'none',
  autoComplete: 'email',
  autoCorrect: false,
  keyboardType: 'email-address',
  textContentType: 'username',
} as const;

function AuthPage({ children }: { readonly children: ReactNode }) {
  const { isDark } = useColors();
  return (
    <SafeAreaView className="flex-1 bg-page">
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-md grow justify-center gap-5 self-center px-6 py-8">
          <View className="flex-row items-center gap-3">
            <Image source={isDark ? require('../../assets/mark-dark.png') : require('../../assets/mark.png')} className="h-12 w-12" accessibilityIgnoresInvertColors />
            <Txt className="text-2xl font-bold">Plandera</Txt>
          </View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Only Plandera's own service has these pages. */
function LegalLinks() {
  const { t, language } = useTexts();
  const { accountUrl } = storedServer();
  if (!accountUrl) return null;
  const open = (path: string) => () => void Linking.openURL(`${accountUrl}/${path}?lang=${language === 'de' ? 'de' : 'en'}`);
  return (
    <View className="flex-row flex-wrap gap-x-5">
      <Button kind="link" label={t('legal.notice')} onPress={open('legal-notice')} className="px-0" />
      <Button kind="link" label={t('legal.privacy')} onPress={open('privacy')} className="px-0" />
    </View>
  );
}

function AuthFooter() {
  const { t, language } = useTexts();
  const router = useRouter();
  const server = storedServer();
  const names = { de: 'Deutsch', en: 'English', es: 'Español' };
  return (
    <View className="gap-4 border-t border-line pt-5">
      <Choice label={t('settings.language')} options={LANGUAGES.map((value) => ({ value, label: names[value] }))} value={language} onChange={changeLanguage} />
      <Pressable accessibilityRole="button" className="min-h-12 justify-center" onPress={() => router.push('/server')}>
        <Txt className="text-sm text-ink-soft">
          {t('mobile.server')}: <Txt className="text-sm underline">{server.appUrl.replace(/^https:\/\//, '')}</Txt>
        </Txt>
      </Pressable>
      <LegalLinks />
    </View>
  );
}

function errorText(t: ReturnType<typeof useTexts>['t'], error: string): string {
  if (error === NETWORK_ERROR_MESSAGE) return t('mobile.noConnection');
  if (/invalid (email|credentials)|unauthori[sz]ed/i.test(error)) return t('mobile.wrongLogin');
  if (/already (exists|registered|in use)/i.test(error)) return t('mobile.emailTaken');
  return error;
}

export function SignInScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    await nextFrame();
    try {
      const result = await backend.auth.signIn({ email: email.trim(), password });
      if (result.error || !result.session) setError(errorText(t, result.error ?? t('mobile.wrongLogin')));
    } catch (reason) {
      setError(errorText(t, reason instanceof Error ? reason.message : String(reason)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthPage>
      <TextField label={t('auth.email')} value={email} onChangeText={setEmail} {...emailInput} />
      <PasswordField label={t('auth.password')} value={password} onChangeText={setPassword} onSubmitEditing={() => void submit()} returnKeyType="go" />
      {error && <Message kind="alert">{error}</Message>}
      <Button label={t('auth.signIn')} busy={busy} disabled={!email.trim() || !password} onPress={() => void submit()} />
      <View className="gap-1">
        <Button kind="quiet" label={t('mobile.createAccount')} onPress={() => router.push('/sign-up')} />
        <Button kind="link" label={t('auth.forgotPassword')} onPress={() => router.push('/forgot-password')} />
      </View>
      <AuthFooter />
    </AuthPage>
  );
}

export function SignUpScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError(t('validation.invalidEmail'));
      return;
    }
    const problem = newPasswordProblem(t, password, repeated);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    await nextFrame();
    offerPhrase({ password, recovered: false }); // Before the session starts, so the main screens don't flash up
    let reason: string | null = null;
    try {
      reason = (await backend.auth.signUp({ email: email.trim(), password })).error;
    } catch (caught) {
      reason = caught instanceof Error ? caught.message : String(caught);
    }
    if (reason) {
      offerPhrase(null);
      setError(errorText(t, reason));
      setBusy(false);
    }
  };

  return (
    <Page title={t('mobile.createAccount')} onBack={() => router.back()} backLabel={t('common.back')}>
      <TextField label={t('auth.email')} value={email} onChangeText={setEmail} {...emailInput} />
      <PasswordField isNew label={t('auth.password')} hint={t('password.minLength', { count: MIN_PASSWORD_LENGTH })} value={password} onChangeText={setPassword} />
      <PasswordField isNew label={t('mobile.repeatPassword')} value={repeated} onChangeText={setRepeated} />
      <Message>{t('mobile.passwordWarning')}</Message>
      {error && <Message kind="alert">{error}</Message>}
      <Button label={t('mobile.createAccount')} busy={busy} disabled={!email || !password || !repeated} onPress={() => void submit()} />
      <LegalLinks />
    </Page>
  );
}

function PhraseInput({ value, onChange }: { readonly value: string; readonly onChange: (value: string) => void }) {
  const { t } = useTexts();
  const words = splitRecoveryPhrase(value);
  const isTyping = /\p{L}$/u.test(value);
  const finished = isTyping ? words.slice(0, -1) : words;
  const unknown = finished.filter((word) => !isRecoveryWord(word));
  const suggestions = isTyping ? suggestRecoveryWords(words[words.length - 1]) : [];
  return (
    <Field label={t('recovery.title')} hint={t('recovery.noWalletPhrase')}>
      <Input
        accessibilityLabel={t('recovery.title')}
        multiline
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        keyboardType={Platform.OS === 'android' ? 'visible-password' : 'default'}
        className="min-h-24"
        textAlignVertical="top"
      />
      {suggestions.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {suggestions.map((word) => (
            <Pressable key={word} accessibilityRole="button" onPress={() => onChange(value.replace(/\p{L}+$/u, `${word} `))} className="min-h-11 justify-center rounded-block bg-sunk px-4">
              <Txt>{word}</Txt>
            </Pressable>
          ))}
        </View>
      )}
      <Txt className={`text-sm ${unknown.length > 0 ? 'text-alert' : 'text-ink-soft'}`}>
        {unknown.length > 0
          ? t('recovery.unknownWords', { words: unknown.join(', ') })
          : t('recovery.wordCount', { count: words.length, total: RECOVERY_PHRASE_WORDS })}
      </Txt>
    </Field>
  );
}

export function ForgotPasswordScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [phrase, setPhrase] = useState('');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const recoveryKey = wordsToRecoveryKey(splitRecoveryPhrase(phrase));
    const problem = recoveryKey ? newPasswordProblem(t, password, repeated) : t('recovery.invalidPhrase');
    if (!recoveryKey || problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    await nextFrame();
    offerPhrase({ password, recovered: true });
    const result = await backend.auth
      .recoverAccount!({ email: email.trim(), recoveryKey, newPassword: password })
      .catch((reason: Error) => ({ error: reason.message, notRecognized: false }));
    if (result.error) {
      offerPhrase(null);
      setError(result.notRecognized ? t('recovery.notRecognized') : passwordErrorText(t, result.error));
      setBusy(false);
    }
  };

  return (
    <Page title={t('recovery.forgotTitle')} onBack={() => router.back()} backLabel={t('auth.backToSignIn')}>
      <Txt className="text-ink-soft">{t('recovery.forgotDescription')}</Txt>
      <TextField label={t('auth.email')} value={email} onChangeText={setEmail} {...emailInput} />
      <PhraseInput value={phrase} onChange={setPhrase} />
      <PasswordField isNew label={t('recovery.newPassword')} hint={t('password.minLength', { count: MIN_PASSWORD_LENGTH })} value={password} onChangeText={setPassword} />
      <PasswordField isNew label={t('recovery.repeatPassword')} value={repeated} onChangeText={setRepeated} />
      {error && <Message kind="alert">{error}</Message>}
      <Button label={t(busy ? 'recovery.recovering' : 'recovery.setNewPassword')} busy={busy} disabled={!email || !phrase || !password || !repeated} onPress={() => void submit()} />
      <Txt className="text-sm text-ink-soft">{t('recovery.noPhrase')}</Txt>
    </Page>
  );
}

/** Right after signing up or recovering the account. */
export function PhraseOfferScreen() {
  const { t } = useTexts();
  const offer = useSession((state) => state.phraseOffer);
  if (!offer) return null;
  const done = () => offerPhrase(null);
  return (
    <Page title={t('recovery.title')}>
      {offer.recovered && <Message>{t('recovery.recovered')}</Message>}
      <Txt className="text-ink-soft">{t('recovery.description')}</Txt>
      <RecoverySetup password={offer.password} onDone={done} onSkip={done} />
    </Page>
  );
}

export function ServerScreen() {
  const { t } = useTexts();
  const router = useRouter();
  const current = storedServer();
  const [address, setAddress] = useState(current.appUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const use = (server: Server) => {
    switchServer(server);
    router.dismissTo('/sign-in');
  };

  const submit = async () => {
    const origin = serverOrigin(address);
    if (!origin) {
      setError(t('mobile.serverInvalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      use(await findServer(origin));
    } catch {
      setError(t('mobile.serverNotFound'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={t('mobile.server')} onBack={() => router.back()} backLabel={t('common.back')}>
      <Txt className="text-ink-soft">{t('mobile.serverHint')}</Txt>
      <TextField label={t('mobile.serverAddress')} value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      {error && <Message kind="alert">{error}</Message>}
      <Button label={t('mobile.useServer')} busy={busy} onPress={() => void submit()} />
      {current.appUrl !== PLANDERA_SERVER.appUrl && <Button kind="quiet" label={t('mobile.useStandardServer')} onPress={() => use(PLANDERA_SERVER)} />}
    </Page>
  );
}
