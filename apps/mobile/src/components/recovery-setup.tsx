import * as Clipboard from 'expo-clipboard';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { passwordErrorText } from '@/utils/auth/password';
import { createRecoveryKey } from '@/utils/cryptography/recovery';
import { recoveryKeyToWords } from '@/utils/cryptography/recovery-phrase';

import { useTexts } from '../i18n/language';
import { backend } from '../platform/backend';
import { Button, Message, TextField, Txt } from './ui';

const WORDS_TO_CHECK = 3;

/** Which words to ask for, in the order of the phrase. */
function pickPositions(count: number): number[] {
  const left = Array.from({ length: count }, (_, index) => index);
  return Array.from({ length: WORDS_TO_CHECK }, () => left.splice(Math.floor(Math.random() * left.length), 1)[0]).sort((a, b) => a - b);
}

export function RecoveryWords({ words }: { readonly words: string[] }) {
  const { t } = useTexts();
  const [copied, setCopied] = useState(false);
  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap rounded-block bg-sunk p-2">
        {words.map((word, index) => (
          <View key={index} accessible className="w-1/2 flex-row gap-3 px-2 py-2">
            <Txt className="w-6 text-right text-ink-soft">{index + 1}</Txt>
            <Txt className="font-medium">{word}</Txt>
          </View>
        ))}
      </View>
      <Button
        kind="quiet"
        icon="copy-outline"
        label={t(copied ? 'recovery.copied' : 'recovery.copy')}
        onPress={() => void Clipboard.setStringAsync(words.join(' ')).then(() => setCopied(true))}
      />
    </View>
  );
}

/** Shows a new phrase, checks that it was written down, and only then saves it. Until then an earlier one stays valid. */
export function RecoverySetup({ password, onDone, onSkip }: { readonly password: string; readonly onDone: () => void; readonly onSkip?: () => void }) {
  const { t } = useTexts();
  const [recoveryKey] = useState(createRecoveryKey);
  const words = useMemo(() => recoveryKeyToWords(recoveryKey), [recoveryKey]);
  const [positions, setPositions] = useState<number[] | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (positions?.some((position) => answers[position]?.trim().toLowerCase() !== words[position])) {
      setError(t('recovery.wordsDoNotMatch'));
      return;
    }
    setSaving(true);
    setError(null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await backend.auth.setRecoveryKey!(password, recoveryKey).catch((reason: Error) => ({ error: reason.message }));
    setSaving(false);
    if (result.error) setError(passwordErrorText(t, result.error));
    else onDone();
  };

  return (
    <View className="gap-4">
      {positions === null ? (
        <>
          <Txt>{t('recovery.writeDown')}</Txt>
          <RecoveryWords words={words} />
          <Txt className="text-sm text-ink-soft">{t('recovery.onlyPlandera')}</Txt>
          <Button
            label={t('recovery.written')}
            onPress={() => {
              setPositions(pickPositions(words.length));
              setAnswers({});
            }}
          />
        </>
      ) : (
        <>
          <Txt>{t('recovery.check')}</Txt>
          {positions.map((position) => (
            <TextField
              key={position}
              label={t('recovery.wordNumber', { number: position + 1 })}
              value={answers[position] ?? ''}
              onChangeText={(text) => setAnswers((current) => ({ ...current, [position]: text }))}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
            />
          ))}
          {error && <Message kind="alert">{error}</Message>}
          <Button label={t('recovery.finish')} busy={saving} onPress={() => void save()} />
          <Button
            kind="quiet"
            label={t('recovery.showWords')}
            disabled={saving}
            onPress={() => {
              setPositions(null);
              setError(null);
            }}
          />
        </>
      )}
      {onSkip && <Button kind="link" label={t('recovery.later')} disabled={saving} onPress={onSkip} />}
    </View>
  );
}
