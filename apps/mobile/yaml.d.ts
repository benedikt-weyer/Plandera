declare module '*.yaml' {
  import type { TranslationObject } from '@/utils/i18n/types';

  const texts: TranslationObject;
  export default texts;
}
