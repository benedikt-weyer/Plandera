import { Alert } from 'react-native';

import { currentTexts } from '../i18n/language';

/** Runs something that changes data and says so if it did not work. True if it did. */
export async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    console.warn('[app]', error);
    Alert.alert(currentTexts().t('mobile.saveFailed'), currentTexts().t('mobile.saveFailedHint'));
    return false;
  }
}
