import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';
import { Field, Txt } from './ui';

export interface Option<T> {
  value: T;
  label: string;
  /** Of a calendar or project. */
  color?: string;
  isAlert?: boolean;
}

/** Choices that come up from the bottom, in reach of the thumb. */
export function ChoiceSheet<T>({ title, options, value, visible, onChoose, onClose }: {
  readonly title: string;
  readonly options: Option<T>[];
  readonly value?: T;
  readonly visible: boolean;
  readonly onChoose: (value: T) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTexts();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel={t('common.close')} className="flex-1 justify-end bg-black/50" onPress={onClose}>
        <Pressable accessible={false} className="max-h-[80%] w-full max-w-xl self-center rounded-t-sheet bg-surface" onPress={() => {}}>
          <Txt accessibilityRole="header" className="px-5 pb-2 pt-5 text-lg font-medium">{title}</Txt>
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 12 }}>
            {options.map((option) => {
              const isChosen = option.value === value;
              return (
                <Pressable
                  key={String(option.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isChosen }}
                  onPress={() => {
                    onClose();
                    onChoose(option.value);
                  }}
                  className="min-h-14 flex-row items-center gap-3 px-5 py-3 active:bg-sunk"
                >
                  {option.color && <View className="h-4 w-4 rounded-full" style={{ backgroundColor: option.color }} />}
                  <Txt className={`flex-1 ${option.isAlert ? 'text-alert' : ''} ${isChosen ? 'font-medium' : ''}`}>{option.label}</Txt>
                  {isChosen && <Ionicons name="checkmark" size={20} color={colors.ink} />}
                </Pressable>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Looks like an input and opens something. */
export function FieldButton({ label, onPress, children }: { readonly label: string; readonly onPress: () => void; readonly children: ReactNode }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="min-h-12 flex-row items-center gap-3 rounded-block border border-line-strong bg-surface px-3 py-2.5 active:bg-sunk"
    >
      <View className="flex-1 flex-row items-center gap-3">{children}</View>
      <Ionicons name="chevron-down" size={18} color={colors.inkSoft} />
    </Pressable>
  );
}

export function Choice<T>({ label, hint, options, value, onChange }: {
  readonly label: string;
  readonly hint?: string;
  readonly options: Option<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const chosen = options.find((option) => option.value === value);
  return (
    <Field label={label} hint={hint}>
      <FieldButton label={`${label}: ${chosen?.label ?? ''}`} onPress={() => setIsOpen(true)}>
        {chosen?.color && <View className="h-4 w-4 rounded-full" style={{ backgroundColor: chosen.color }} />}
        <Txt numberOfLines={1} className="shrink">{chosen?.label ?? ''}</Txt>
      </FieldButton>
      <ChoiceSheet title={label} options={options} value={value} visible={isOpen} onChoose={onChange} onClose={() => setIsOpen(false)} />
    </Field>
  );
}
