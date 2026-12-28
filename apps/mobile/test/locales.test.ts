import { describe, expect, it } from 'vitest';

import de from '../locales/de.yaml';
import en from '../locales/en.yaml';
import es from '../locales/es.yaml';

type Texts = Record<string, unknown>;
const flat = (texts: Texts, prefix = ''): [string, string][] =>
  Object.entries(texts).flatMap(([key, value]) => (typeof value === 'string' ? [[prefix + key, value] as [string, string]] : flat(value as Texts, `${prefix}${key}.`)));
const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();

describe('the texts', () => {
  it.each([['de', de], ['es', es]])('%s has the same keys and placeholders as English', (_, texts) => {
    const expected = Object.fromEntries(flat(en as Texts).map(([key, text]) => [key, slots(text)]));
    expect(Object.fromEntries(flat(texts as Texts).map(([key, text]) => [key, slots(text)]))).toEqual(expected);
  });
});
