import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { format } from 'date-fns';
import { useState } from 'react';
import { Modal, Platform, Pressable, View } from 'react-native';

import { useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';
import { FieldButton } from './choose';
import { Button, Txt } from './ui';

interface PickerProps {
  readonly label: string;
  readonly mode: 'date' | 'time';
  readonly value: Date | null;
  /** Shown while there is no value; also where the picker starts then. */
  readonly placeholder?: string;
  readonly onChange: (value: Date) => void;
  readonly className?: string;
}

/** The phone's own date and time picker behind a field. */
export function DateTimeField({ label, mode, value, placeholder, onChange, className }: PickerProps) {
  const { t, language, locale } = useTexts();
  const { isDark } = useColors();
  const [draft, setDraft] = useState<Date | null>(null);
  const text = value ? format(value, mode === 'date' ? 'EEE, PP' : 'HH:mm', { locale }) : (placeholder ?? '');

  const open = () => {
    const start = value ?? new Date();
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: start,
        mode,
        is24Hour: true,
        onValueChange: (_event, chosen) => onChange(chosen),
      });
    } else {
      setDraft(start);
    }
  };

  return (
    <View className={className}>
      <FieldButton label={`${label}: ${text}`} onPress={open}>
        <Txt numberOfLines={1} className={value ? 'shrink' : 'shrink text-ink-soft'}>{text}</Txt>
      </FieldButton>
      {draft && (
        <Modal transparent animationType="fade" onRequestClose={() => setDraft(null)}>
          <Pressable className="flex-1 justify-end bg-black/50" onPress={() => setDraft(null)}>
            <Pressable className="gap-3 rounded-t-sheet bg-surface p-5 pb-10" onPress={() => {}}>
              <DateTimePicker
                value={draft}
                mode={mode}
                display={mode === 'date' ? 'inline' : 'spinner'}
                locale={language}
                themeVariant={isDark ? 'dark' : 'light'}
                onValueChange={(_event, chosen) => setDraft(chosen)}
              />
              <Button
                label={t('mobile.apply')}
                onPress={() => {
                  onChange(draft);
                  setDraft(null);
                }}
              />
            </Pressable>
          </Pressable>
        </Modal>
      )}
    </View>
  );
}
