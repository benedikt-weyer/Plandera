import { Rubik_400Regular, Rubik_500Medium, Rubik_600SemiBold, useFonts } from '@expo-google-fonts/rubik';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useCallback, useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { dayKey } from '../src/data/days';
import { useSession, useSessionLifecycle } from '../src/data/session';
import { useOpenedReminder, useReminders } from '../src/notifications/reminders';
import { useColors } from '../src/theme/theme';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colors = useColors();
  const router = useRouter();
  const [fontsReady, fontsFailed] = useFonts({ Rubik_400Regular, Rubik_500Medium, Rubik_600SemiBold });
  const isSignedIn = useSession((state) => state.email !== null);
  const offersPhrase = useSession((state) => state.phraseOffer !== null);
  const isReady = fontsReady || fontsFailed !== null;

  useSessionLifecycle();
  useReminders();
  useOpenedReminder(useCallback((day) => isSignedIn && router.navigate({ pathname: '/', params: { day: dayKey(day) } }), [isSignedIn, router]));

  useEffect(() => {
    if (isReady) void SplashScreen.hideAsync();
  }, [isReady]);
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.page);
  }, [colors.page]);

  if (!isReady) return null;

  const base = colors.isDark ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: { ...base.colors, background: colors.page, card: colors.surface, text: colors.ink, border: colors.line, primary: colors.ink },
  };

  return (
    <SafeAreaProvider>
      <ThemeProvider value={theme}>
        <StatusBar style={colors.isDark ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.page } }}>
          <Stack.Protected guard={isSignedIn && !offersPhrase}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="event" options={{ presentation: 'modal' }} />
            <Stack.Screen name="task" options={{ presentation: 'modal' }} />
            <Stack.Screen name="settings/password" />
            <Stack.Screen name="settings/recovery" />
            <Stack.Screen name="settings/reminders" />
          </Stack.Protected>
          <Stack.Protected guard={isSignedIn && offersPhrase}>
            <Stack.Screen name="recovery-phrase" />
          </Stack.Protected>
          <Stack.Protected guard={!isSignedIn}>
            <Stack.Screen name="sign-in" />
            <Stack.Screen name="sign-up" />
            <Stack.Screen name="forgot-password" />
            <Stack.Screen name="server" />
          </Stack.Protected>
        </Stack>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
