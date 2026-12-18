'use client';

import { useEffect, useState } from "react";
import { useTranslation } from "@/utils/context/LanguageContext";
import { getAccountUrl, openAccountPages } from "@/utils/auth/account-pages";
import { Button } from "../ui/button";

/** Opens the account and billing pages, already signed in. Hidden when none are configured. */
export default function AccountButton() {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getAccountUrl().then((url) => setAvailable(!!url));
  }, []);

  if (!available) {
    return null;
  }

  return (
    <Button
      variant="outline"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void openAccountPages().finally(() => setBusy(false));
      }}
    >
      {t('auth.accountAndBilling')}
    </Button>
  );
}
