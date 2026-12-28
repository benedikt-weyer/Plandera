'use client';

import { Copy, Download, Printer } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { getBackend } from '@/utils/api/backend-interface';
import { useTranslation } from '@/utils/context/LanguageContext';

const FILE_NAME = 'plandera-recovery-phrase.txt';

/** Shows a recovery phrase, with ways to keep it. */
export function RecoveryWords({ words }: Readonly<{ words: string[] }>) {
  const { t } = useTranslation();

  /** The sheet to keep: what it is for, whose it is, and the numbered words. */
  const sheet = async () => {
    const { data } = await getBackend().auth.getSession();
    return [
      t('recovery.sheetTitle'),
      ...(data.session ? [data.session.user.email] : []),
      '',
      ...words.map((word, index) => `${index + 1}. ${word}`),
      '',
      t('recovery.sheetHint', { url: `${window.location.origin}/forgot-password` }),
    ].join('\n');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(words.join(' '));
      toast.success(t('recovery.copied'));
    } catch {
      toast.error(t('recovery.copyFailed'));
    }
  };

  const download = async () => {
    const url = URL.createObjectURL(new Blob([await sheet()], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = FILE_NAME;
    link.click();
    URL.revokeObjectURL(url);
  };

  const print = async () => {
    const text = await sheet();
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
    document.body.append(frame);
    const page = frame.contentDocument!;
    const content = page.createElement('pre');
    content.style.cssText = 'font:14pt/1.6 sans-serif;white-space:pre-wrap';
    content.textContent = text;
    page.body.append(content);
    frame.contentWindow!.addEventListener('afterprint', () => frame.remove());
    frame.contentWindow!.print();
  };

  return (
    <div className="space-y-4">
      <ol className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border bg-muted/50 p-4 sm:grid-cols-3" translate="no">
        {words.map((word, index) => (
          <li key={index} className="flex gap-2">
            <span className="w-6 select-none text-right text-muted-foreground">{index + 1}.</span>
            <span className="font-medium">{word}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void print()}>
          <Printer className="mr-2 h-4 w-4" />
          {t('recovery.print')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void download()}>
          <Download className="mr-2 h-4 w-4" />
          {t('recovery.download')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          <Copy className="mr-2 h-4 w-4" />
          {t('recovery.copy')}
        </Button>
      </div>
    </div>
  );
}
