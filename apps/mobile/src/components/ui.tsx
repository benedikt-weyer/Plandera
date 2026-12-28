import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps, ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type TextProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useColors } from '../theme/theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];

export function Txt({ className = '', ...props }: TextProps) {
  // A weight given by the caller replaces the normal one.
  const font = /\bfont-(medium|bold)\b/.test(className) ? '' : 'font-sans';
  const color = /\btext-(ink|on|alert|done|caution)/.test(className) ? '' : 'text-ink';
  const size = /\btext-(xs|sm|base|lg|xl|2xl)\b/.test(className) ? '' : 'text-base';
  return <Text className={`${font} ${color} ${size} ${className}`} {...props} />;
}

interface ButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly kind?: 'action' | 'quiet' | 'alert' | 'link';
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly icon?: IconName;
  readonly className?: string;
}

const BUTTONS = {
  action: { box: 'bg-action', text: 'text-on-action' },
  quiet: { box: 'border border-line-strong', text: 'text-ink' },
  alert: { box: 'border border-alert', text: 'text-alert' },
  link: { box: '', text: 'text-ink underline' },
};

export function Button({ label, onPress, kind = 'action', busy, disabled, icon, className = '' }: ButtonProps) {
  const colors = useColors();
  const { box, text } = BUTTONS[kind];
  const tint = { action: colors.onAction, quiet: colors.ink, alert: colors.alert, link: colors.ink }[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      className={`min-h-12 flex-row items-center justify-center gap-2 rounded-block px-4 py-3 active:opacity-70 ${box} ${disabled || busy ? 'opacity-50' : ''} ${className}`}
    >
      {busy ? <ActivityIndicator color={tint} /> : icon && <Ionicons name={icon} size={20} color={tint} />}
      <Txt className={`shrink text-center font-medium ${text}`}>{label}</Txt>
    </Pressable>
  );
}

export function IconButton({ name, label, onPress, color }: { readonly name: IconName; readonly label: string; readonly onPress: () => void; readonly color?: string }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="h-12 w-12 items-center justify-center rounded-full active:bg-sunk"
    >
      <Ionicons name={name} size={24} color={color ?? colors.ink} />
    </Pressable>
  );
}

export function Field({ label, hint, children }: { readonly label: string; readonly hint?: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1.5">
      <Txt className="text-sm font-medium">{label}</Txt>
      {children}
      {hint && <Txt className="text-sm text-ink-soft">{hint}</Txt>}
    </View>
  );
}

export function Input({ className = '', ...props }: TextInputProps) {
  const colors = useColors();
  return (
    <TextInput
      className={`min-h-12 rounded-block border border-line-strong bg-surface px-3 py-2.5 font-sans text-base text-ink ${className}`}
      placeholderTextColor={colors.inkSoft}
      selectionColor={colors.lineStrong}
      cursorColor={colors.ink}
      {...props}
    />
  );
}

export function TextField({ label, hint, ...props }: TextInputProps & { readonly label: string; readonly hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input accessibilityLabel={label} {...props} />
    </Field>
  );
}

export function PasswordField(props: TextInputProps & { readonly label: string; readonly hint?: string; readonly isNew?: boolean }) {
  const { isNew, ...rest } = props;
  return (
    <TextField
      secureTextEntry
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={isNew ? 'new-password' : 'current-password'}
      textContentType={isNew ? 'newPassword' : 'password'}
      {...rest}
    />
  );
}

export function Toggle({ label, hint, value, onChange }: { readonly label: string; readonly hint?: string; readonly value: boolean; readonly onChange: (value: boolean) => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      onPress={() => onChange(!value)}
      className="min-h-12 flex-row items-center gap-4"
    >
      <View className="flex-1 gap-0.5">
        <Txt>{label}</Txt>
        {hint && <Txt className="text-sm text-ink-soft">{hint}</Txt>}
      </View>
      <Switch
        importantForAccessibility="no"
        accessibilityElementsHidden
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.isDark ? colors.lineStrong : colors.action, false: colors.line }}
        thumbColor="#ffffff"
        ios_backgroundColor={colors.line}
      />
    </Pressable>
  );
}

export function Message({ kind = 'info', children }: { readonly kind?: 'info' | 'alert' | 'caution'; readonly children: ReactNode }) {
  const look = {
    info: { box: 'bg-sunk', text: 'text-ink' },
    alert: { box: 'bg-alert-wash', text: 'text-alert' },
    caution: { box: 'bg-caution-wash', text: 'text-caution' },
  }[kind];
  return (
    <View accessibilityLiveRegion="polite" accessibilityRole={kind === 'alert' ? 'alert' : undefined} className={`rounded-block px-4 py-3 ${look.box}`}>
      <Txt className={`text-sm ${look.text}`}>{children}</Txt>
    </View>
  );
}

/** A scrolling page with a way back; its fields stay above the keyboard. */
export function Page({ title, onBack, backIcon = 'arrow-back', backLabel, action, children }: {
  readonly title: string;
  readonly onBack?: () => void;
  readonly backIcon?: IconName;
  readonly backLabel?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SafeAreaView className="flex-1 bg-page">
      <View className="min-h-14 flex-row items-center gap-1 px-2">
        {onBack ? <IconButton name={backIcon} label={backLabel ?? title} onPress={onBack} /> : <View className="w-2" />}
        <Txt accessibilityRole="header" numberOfLines={1} className="flex-1 text-xl font-medium">{title}</Txt>
        {action}
      </View>
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-xl gap-5 self-center px-4 pb-10 pt-2">
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Section({ title, hint, children }: { readonly title: string; readonly hint?: string; readonly children: ReactNode }) {
  return (
    <View className="gap-3 rounded-block bg-surface p-4">
      <View className="gap-1">
        <Txt accessibilityRole="header" className="text-lg font-medium">{title}</Txt>
        {hint && <Txt className="text-sm text-ink-soft">{hint}</Txt>}
      </View>
      {children}
    </View>
  );
}

export function LinkRow({ label, value, icon = 'chevron-forward', onPress }: { readonly label: string; readonly value?: string; readonly icon?: IconName; readonly onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="min-h-12 flex-row items-center gap-3 active:opacity-60">
      <Txt className="flex-1">{label}</Txt>
      {value && <Txt numberOfLines={1} className="max-w-[55%] shrink text-ink-soft">{value}</Txt>}
      <Ionicons name={icon} size={18} color={colors.inkSoft} />
    </Pressable>
  );
}
