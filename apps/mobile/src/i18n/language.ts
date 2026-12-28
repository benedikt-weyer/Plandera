import { getLocales } from 'expo-localization';
import { de, enUS, es } from 'date-fns/locale';
import type { Locale } from 'date-fns';
import { create } from 'zustand';

import { setLanguage as setSharedLanguage, setTranslations, t as translate } from '@/utils/i18n/i18n';
import type { Language, TranslationParams } from '@/utils/i18n/types';
import sharedDe from '@/public/locales/de.yaml';
import sharedEn from '@/public/locales/en.yaml';
import sharedEs from '@/public/locales/es.yaml';

import mobileDe from '../../locales/de.yaml';
import mobileEn from '../../locales/en.yaml';
import mobileEs from '../../locales/es.yaml';

// The web app's texts, and under `mobile` those that only this app has.
setTranslations({
  en: { ...sharedEn, mobile: mobileEn },
  de: { ...sharedDe, mobile: mobileDe },
  es: { ...sharedEs, mobile: mobileEs },
});

export const LANGUAGES: Language[] = ['de', 'en', 'es'];
const LOCALES: Record<Language, Locale> = { de, en: enUS, es };

const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language);

function initialLanguage(): Language {
  const stored = localStorage.getItem('language');
  if (isLanguage(stored)) return stored;
  const device = getLocales().map((locale) => locale.languageCode).find(isLanguage);
  return device ?? 'en';
}

const useLanguageStore = create<{ language: Language }>(() => {
  const language = initialLanguage();
  setSharedLanguage(language);
  return { language };
});

export function changeLanguage(language: Language): void {
  setSharedLanguage(language);
  localStorage.setItem('language', language);
  useLanguageStore.setState({ language });
}

export type Translate = (key: string, params?: TranslationParams) => string;

/** For code outside of screens. */
export const currentTexts = () => {
  const { language } = useLanguageStore.getState();
  return { t: translate as Translate, language, locale: LOCALES[language] };
};

export function useTexts() {
  const language = useLanguageStore((state) => state.language);
  return { t: translate as Translate, language, locale: LOCALES[language] };
}
