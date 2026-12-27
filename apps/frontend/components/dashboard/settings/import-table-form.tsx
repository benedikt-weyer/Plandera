'use client';

import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useDateLocale, useLanguage, useTranslation } from '@/utils/context/LanguageContext';
import { dateOrder, readTableTodos, TABLE_FIELDS, type ImportTable, type TableChoice, type TableField } from '@/utils/import/table';

const NONE = 'none';
const SHOWN_TODOS = 3;

interface ImportTableFormProps {
  readonly table: ImportTable;
  readonly choice: TableChoice;
  readonly onChange: (choice: TableChoice) => void;
}

/** Asks which column of a CSV file holds what, and shows what comes of it. */
export function ImportTableForm({ table, choice, onChange }: ImportTableFormProps) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const dateLocale = useDateLocale();
  const todos = readTableTodos(table, choice, language).flatMap((source) => source.todos);

  const setColumn = (field: TableField, value: string) =>
    onChange({ ...choice, fields: { ...choice.fields, [field]: value === NONE ? undefined : Number(value) } });

  return (
    <fieldset className="space-y-3 rounded-lg border p-4">
      <legend className="px-1 font-medium">{table.name}</legend>
      <p className="text-sm text-muted-foreground">{t('calendarImport.table.description')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {TABLE_FIELDS.map((field) => (
          <div key={field} className="space-y-1">
            <Label>{t(`calendarImport.table.fields.${field}`)}</Label>
            <Select value={String(choice.fields[field] ?? NONE)} onValueChange={(value) => setColumn(field, value)}>
              <SelectTrigger aria-label={t(`calendarImport.table.fields.${field}`)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('calendarImport.table.none')}</SelectItem>
                {table.columns.map((column, index) => (
                  <SelectItem key={index} value={String(index)}>{column}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
        {dateOrder(table, choice.fields.due) === null && (
          <div className="space-y-1">
            <Label>{t('calendarImport.table.order')}</Label>
            <Select
              value={choice.monthFirst ? 'month' : 'day'}
              onValueChange={(value) => onChange({ ...choice, monthFirst: value === 'month' })}
            >
              <SelectTrigger aria-label={t('calendarImport.table.order')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">{t('calendarImport.table.dayFirst')}</SelectItem>
                <SelectItem value="month">{t('calendarImport.table.monthFirst')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      {todos.length > 0 ? (
        <div className="text-sm text-muted-foreground">
          <p>{t('calendarImport.table.preview')}</p>
          <ul className="list-disc pl-5">
            {todos.slice(0, SHOWN_TODOS).map(({ uid, title, due }) => (
              <li key={uid}>
                {title}
                {due && ` (${due.toLocaleDateString(dateLocale?.code, { day: 'numeric', month: 'long', year: 'numeric' })})`}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-amber-700">{t('calendarImport.table.needsTitle')}</p>
      )}
    </fieldset>
  );
}
