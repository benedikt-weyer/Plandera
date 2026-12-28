'use client';

import { useEffect, useState } from 'react';
import { getAccountUrl } from '@/utils/auth/account-pages';
import { useLanguage } from '@/utils/context/LanguageContext';

const PAGES = [
  { path: 'legal-notice', label: 'legal.notice' },
  { path: 'privacy', label: 'legal.privacy' },
] as const;

/**
 * Links to the legal pages on the account pages' site. Only the managed service
 * has one; a self-hosted app shows nothing.
 */
export function LegalLinks() {
  const { t, language } = useLanguage();
  const [accountUrl, setAccountUrl] = useState<string | null>(null);

  useEffect(() => {
    void getAccountUrl().then(setAccountUrl);
  }, []);

  if (!accountUrl) {
    return null;
  }

  // The pages exist in German and English.
  const query = `?lang=${language === 'de' ? 'de' : 'en'}`;
  return (
    <nav aria-label={t('legal.links')} className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
      {PAGES.map(({ path, label }) => (
        <a
          key={path}
          href={`${accountUrl.replace(/\/+$/, '')}/${path}${query}`}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4 hover:text-foreground"
        >
          {t(label)}
        </a>
      ))}
    </nav>
  );
}
