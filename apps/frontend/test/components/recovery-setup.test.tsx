import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import { RecoveryPhraseInput } from '@/components/auth/recovery-phrase-input';
import { RecoverySetup } from '@/components/auth/recovery-setup';
import { recoveryKeyToWords } from '@/utils/cryptography/recovery-phrase';

const auth = {
  getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
  setRecoveryKey: jest.fn(),
  revealRecoveryKey: jest.fn(),
};
jest.mock('@/utils/api/backend-interface', () => ({ getBackend: () => ({ auth }) }));
jest.mock('@/utils/context/LanguageContext', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => (params ? `${key} ${Object.values(params).join(' ')}` : key),
  }),
}));

const shownWords = () => screen.getAllByRole('listitem').map((item) => item.textContent!.replace(/^\d+\./, ''));

/** Fills in the words asked for; `wrong` spoils the last one. */
function answer(words: string[], wrong = false) {
  const fields = screen.getAllByLabelText(/recovery\.wordNumber/) as HTMLInputElement[];
  expect(fields).toHaveLength(3);
  fields.forEach((field, index) => {
    const word = words[Number(field.id.replace('recovery-word-', ''))];
    fireEvent.change(field, { target: { value: wrong && index === 2 ? 'zoo zoo' : ` ${word.toUpperCase()}` } });
  });
  fireEvent.click(screen.getByText('recovery.finish'));
}

beforeEach(() => {
  auth.setRecoveryKey.mockReset().mockResolvedValue({ error: null });
  auth.revealRecoveryKey.mockReset().mockResolvedValue({ recoveryKey: null, error: null });
});

describe('RecoverySetup', () => {
  it('saves the phrase only once the words were entered again', async () => {
    const onDone = jest.fn();
    render(<RecoverySetup password="secret" onDone={onDone} />);
    const words = shownWords();
    expect(words).toHaveLength(12);

    fireEvent.click(screen.getByText('recovery.written'));
    expect(screen.queryByRole('listitem')).toBeNull();
    answer(words, true);
    expect(await screen.findByRole('alert')).toHaveTextContent('recovery.wordsDoNotMatch');
    expect(auth.setRecoveryKey).not.toHaveBeenCalled();

    answer(words);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [password, key] = auth.setRecoveryKey.mock.calls[0];
    expect(password).toBe('secret');
    expect(recoveryKeyToWords(key)).toEqual(words);
  });

  it('keeps the same words when going back, and can be skipped at sign-up only', () => {
    const onSkip = jest.fn();
    const { unmount } = render(<RecoverySetup password="secret" onDone={jest.fn()} onSkip={onSkip} />);
    const words = shownWords();
    fireEvent.click(screen.getByText('recovery.written'));
    fireEvent.click(screen.getByText('recovery.showWords'));
    expect(shownWords()).toEqual(words);
    fireEvent.click(screen.getByText('recovery.later'));
    expect(onSkip).toHaveBeenCalled();
    expect(auth.setRecoveryKey).not.toHaveBeenCalled();
    unmount();

    render(<RecoverySetup password="secret" onDone={jest.fn()} />);
    expect(screen.queryByText('recovery.later')).toBeNull();
  });

  it('asks for the password first and shows no words with a wrong one', async () => {
    auth.revealRecoveryKey.mockResolvedValueOnce({ recoveryKey: null, error: 'The current password is wrong.' });
    render(<RecoverySetup onDone={jest.fn()} />);
    const field = screen.getByLabelText('recovery.enterPassword');
    fireEvent.change(field, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByText('common.continue'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The current password is wrong.');
    expect(screen.queryByRole('listitem')).toBeNull();

    fireEvent.change(field, { target: { value: 'right' } });
    await act(async () => fireEvent.click(screen.getByText('common.continue')));
    expect(shownWords()).toHaveLength(12);
  });
});

describe('RecoveryPhraseInput', () => {
  function Field() {
    const [value, setValue] = useState('');
    return <RecoveryPhraseInput id="phrase" value={value} onChange={setValue} />;
  }

  it('completes the word being typed and names unknown words', () => {
    render(<Field />);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: 'legal winn' } });
    fireEvent.click(screen.getByText('winner'));
    expect(field.value).toBe('legal winner ');
    expect(screen.getByText('recovery.wordCount 2 12')).toBeInTheDocument();

    fireEvent.change(field, { target: { value: 'legal winer thank' } });
    expect(screen.getByText('recovery.unknownWords winer')).toBeInTheDocument();
  });
});
