import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PasswordSection } from '@/components/dashboard/settings/password-section';
import { WRONG_PASSWORD } from '@/utils/auth/password';

const auth = { getSession: jest.fn(), updatePassword: jest.fn() };
const mockSuccess = jest.fn();
jest.mock('@/utils/api/backend-interface', () => ({ getBackend: () => ({ auth }) }));
jest.mock('sonner', () => ({ toast: { success: (text: string) => mockSuccess(text) } }));
jest.mock('@/utils/context/LanguageContext', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => (params ? `${key} ${Object.values(params).join(' ')}` : key),
  }),
}));

const signedInAs = (kind: 'user' | 'api_user') =>
  auth.getSession.mockResolvedValue({
    data: { session: { user: { email: 'a@example.com' }, currentPrincipal: { kind } } },
    error: null,
  });

async function fill(current: string, next: string, repeated = next) {
  if (!screen.queryByLabelText('password.current')) fireEvent.click(await screen.findByText('password.change'));
  fireEvent.change(screen.getByLabelText('password.current'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('recovery.newPassword'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('recovery.repeatPassword'), { target: { value: repeated } });
  fireEvent.click(screen.getByText('password.change'));
}

beforeEach(() => {
  jest.clearAllMocks();
  signedInAs('user');
  auth.updatePassword.mockResolvedValue({ error: null });
});

it('changes the password and closes the form', async () => {
  render(<PasswordSection />);
  await fill('old', 'ten letters');
  await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith('password.changed'));
  expect(auth.updatePassword).toHaveBeenCalledWith({ currentPassword: 'old', password: 'ten letters' });
  expect(screen.queryByLabelText('password.current')).toBeNull();
});

it('refuses short and mistyped new passwords before asking the server', async () => {
  render(<PasswordSection />);
  await fill('old', 'nine char');
  expect(screen.getByRole('alert').textContent).toBe('recovery.passwordTooShort 10');
  await fill('old', 'ten letters', 'ten lettres');
  expect(screen.getByRole('alert').textContent).toBe('recovery.passwordsDiffer');
  expect(auth.updatePassword).not.toHaveBeenCalled();
});

it('keeps the form open when the current password is wrong', async () => {
  auth.updatePassword.mockResolvedValue({ error: WRONG_PASSWORD });
  render(<PasswordSection />);
  await fill('wrong', 'ten letters');
  expect((await screen.findByRole('alert')).textContent).toBe('password.wrong');
  expect((screen.getByLabelText('recovery.newPassword') as HTMLInputElement).value).toBe('ten letters');
});

it('is hidden from API users', async () => {
  signedInAs('api_user');
  const { container } = render(<PasswordSection />);
  await waitFor(() => expect(auth.getSession).toHaveBeenCalled());
  expect(container.innerHTML).toBe('');
});
