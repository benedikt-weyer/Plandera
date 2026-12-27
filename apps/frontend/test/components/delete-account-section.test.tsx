import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockDeleteAccount = jest.fn();
const mockOpenAccountPages = jest.fn();
let mockAccountUrl: string | null = null;

jest.mock('@/app/settings/api', () => ({ deleteAccount: () => mockDeleteAccount() }));
jest.mock('@/utils/auth/account-pages', () => ({
  getAccountUrl: async () => mockAccountUrl,
  openAccountPages: (next?: string) => mockOpenAccountPages(next),
}));
jest.mock('@/utils/api/backend-interface', () => ({
  getBackend: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { email: 'Me@example.com' } } }, error: null }) },
  }),
}));
jest.mock('@/utils/context/LanguageContext', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { DeleteAccountSection } from '@/components/dashboard/settings/delete-account-section';

describe('DeleteAccountSection', () => {
  beforeEach(() => jest.clearAllMocks());

  it('opens the account pages where there are any, because they end the subscription', async () => {
    mockAccountUrl = 'https://account.example.com';
    render(<DeleteAccountSection />);
    fireEvent.click(await screen.findByText('settings.deleteAccountOpen'));
    expect(mockOpenAccountPages).toHaveBeenCalledWith('/profile?section=delete-account');
    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });

  it('deletes only after the email is typed, and shows a failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockAccountUrl = null;
    mockDeleteAccount.mockRejectedValue(new Error('no'));
    render(<DeleteAccountSection />);
    const open = await screen.findByRole('button', { name: 'settings.deleteAccount' });
    await waitFor(() => expect(open).toHaveProperty('disabled', false));
    fireEvent.click(open);

    const confirm = screen.getByRole('button', { name: 'settings.deleteAccount' });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('settings.typeToConfirm'), { target: { value: 'me@example.com ' } });
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(confirm);

    expect((await screen.findByRole('alert')).textContent).toBe('settings.failedToDeleteAccount');
    expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
  });
});
