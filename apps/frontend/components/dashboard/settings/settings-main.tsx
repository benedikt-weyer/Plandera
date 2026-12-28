'use client';

import { useState } from 'react';
import { useEncryptionKey } from '@/hooks/cryptography/useEncryptionKey';
import { useError } from '@/utils/context/ErrorContext';
import { useTranslation } from '@/utils/context/LanguageContext';
import { ExportSection } from './export-section';
import { ImportSection } from './import-section';
import { ImportCalendarsSection } from './import-calendars-section';
import { DeleteSection } from './delete-section';
import { FixSection } from './fix-section';
import { InstallSection } from './install-section';
import { PreferencesSection } from './preferences-section';
import { RemindersSection } from './reminders-section';
import { PasswordSection } from './password-section';
import { RecoverySection } from './recovery-section';
import { ApiUsersSection } from './api-users-section';
import { StatusSection } from './status-section';
import { LegalLinks } from '@/components/legal-links';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function SettingsMain() {
  const { encryptionKey, isLoading: isLoadingKey } = useEncryptionKey();
  const { setError } = useError();
  const { t } = useTranslation();

  if (isLoadingKey) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="text-center">
          <p>{t('settings.loading')}</p>
        </div>
      </div>
    );
  }

  if (!encryptionKey) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="text-center">
          <p className="text-red-600 mb-4">{t('settings.encryptionKeyNotAvailable')}</p>
          <p>{t('settings.pleaseRefresh')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Tabs defaultValue="preferences" className="w-full">
        <TabsList className="grid h-auto w-full grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="preferences">{t('settings.preferences')}</TabsTrigger>
          <TabsTrigger value="apiUsers">API Users</TabsTrigger>
          <TabsTrigger value="data">{t('settings.dataManagement')}</TabsTrigger>
          <TabsTrigger value="status">{t('settings.status')}</TabsTrigger>
        </TabsList>

        <TabsContent value="preferences" className="space-y-4">
          <InstallSection />
          <PreferencesSection />
          <RemindersSection />
          <PasswordSection />
          <RecoverySection />
        </TabsContent>

        <TabsContent value="apiUsers" className="space-y-4">
          <ApiUsersSection />
        </TabsContent>

        <TabsContent value="data" className="space-y-4">
          <ExportSection encryptionKey={encryptionKey} />
          <ImportCalendarsSection />
          <ImportSection encryptionKey={encryptionKey} />
          <FixSection encryptionKey={encryptionKey} />
          <DeleteSection />
        </TabsContent>

        <TabsContent value="status" className="space-y-4">
          <StatusSection />
        </TabsContent>
      </Tabs>
      <LegalLinks />
    </div>
  );
} 