'use client';

import { useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/utils/context/LanguageContext';
import {
  isRecoveryWord,
  RECOVERY_PHRASE_WORDS,
  splitRecoveryPhrase,
  suggestRecoveryWords,
} from '@/utils/cryptography/recovery-phrase';

interface RecoveryPhraseInputProps {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}

/** A field for the 12 words: suggests the word being typed and names the ones that are not on the list. */
export function RecoveryPhraseInput({ id, value, onChange }: RecoveryPhraseInputProps) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);

  const words = splitRecoveryPhrase(value);
  // The last word is still being typed until something follows it.
  const typing = /\p{L}$/u.test(value) ? words[words.length - 1] : '';
  const unknown = words.filter(
    (word, index) => !isRecoveryWord(word) && !(typing && index === words.length - 1 && suggestRecoveryWords(word).length > 0),
  );
  const suggestions = suggestRecoveryWords(typing).filter((word) => word !== typing);

  const complete = (word: string) => {
    onChange(`${value.slice(0, value.length - typing.length)}${word} `);
    field.current?.focus();
  };

  return (
    <div className="space-y-2">
      <Textarea
        ref={field}
        id={id}
        rows={3}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        translate="no"
        aria-describedby={`${id}-state`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {suggestions.map((word) => (
            <Button key={word} type="button" size="sm" variant="secondary" onClick={() => complete(word)}>
              {word}
            </Button>
          ))}
        </div>
      )}
      <p id={`${id}-state`} className={`text-sm ${unknown.length > 0 ? 'text-destructive' : 'text-muted-foreground'}`}>
        {unknown.length > 0
          ? t('recovery.unknownWords', { words: unknown.join(', ') })
          : t('recovery.wordCount', { count: String(words.length), total: String(RECOVERY_PHRASE_WORDS) })}
      </p>
    </div>
  );
}
