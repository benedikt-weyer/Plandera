import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';

import type { IconName } from '../../src/components/ui';
import { useTexts } from '../../src/i18n/language';
import { useColors } from '../../src/theme/theme';

const icon = (active: IconName, inactive: IconName) =>
  function TabIcon({ color, focused, size }: { color: unknown; focused: boolean; size: number }) {
    return <Ionicons color={String(color)} name={focused ? active : inactive} size={size} />;
  };

const calendarIcon = icon('calendar', 'calendar-outline');
const tasksIcon = icon('checkmark-circle', 'checkmark-circle-outline');
const settingsIcon = icon('settings', 'settings-outline');

export default function TabsLayout() {
  const { t } = useTexts();
  const colors = useColors();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.page },
        tabBarActiveTintColor: colors.ink,
        tabBarInactiveTintColor: colors.inkSoft,
        tabBarLabelStyle: { fontFamily: 'Rubik_500Medium', fontSize: 12 },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line },
        tabBarHideOnKeyboard: true,
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('calendar.calendar'), tabBarIcon: calendarIcon }} />
      <Tabs.Screen name="tasks" options={{ title: t('mobile.tasks'), tabBarIcon: tasksIcon }} />
      <Tabs.Screen name="settings" options={{ title: t('settings.settings'), tabBarIcon: settingsIcon }} />
    </Tabs>
  );
}
