'use client';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { installApp, useInstallWay } from '@/stores/install-store';
import { useTranslation } from '@/utils/context/LanguageContext';

export function InstallSection() {
  const { t } = useTranslation();
  const way = useInstallWay();

  if (!way) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('install.title')}</CardTitle>
        <CardDescription>{t('install.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {way === 'button' ? (
          <Button onClick={() => void installApp()}>{t('install.install')}</Button>
        ) : (
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {[1, 2, 3].map((step) => (
              <li key={step}>{t(`install.${way}.step${step}`)}</li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
