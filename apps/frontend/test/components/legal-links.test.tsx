import { render, screen, waitFor } from '@testing-library/react';
import { LegalLinks } from '@/components/legal-links';
import { getAccountUrl } from '@/utils/auth/account-pages';

let language = 'de';
jest.mock('@/utils/auth/account-pages', () => ({ getAccountUrl: jest.fn() }));
jest.mock('@/utils/context/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key, language }),
}));

const accountUrl = getAccountUrl as jest.Mock;

describe('LegalLinks', () => {
  it('links to the legal pages of the managed service in the app\'s language', async () => {
    accountUrl.mockResolvedValue('https://example.com/');
    const { unmount } = render(<LegalLinks />);
    expect(await screen.findByText('legal.notice')).toHaveAttribute('href', 'https://example.com/legal-notice?lang=de');
    expect(screen.getByText('legal.privacy')).toHaveAttribute('href', 'https://example.com/privacy?lang=de');
    unmount();

    language = 'es';
    render(<LegalLinks />);
    expect(await screen.findByText('legal.notice')).toHaveAttribute('href', 'https://example.com/legal-notice?lang=en');
  });

  it('shows nothing on a self-hosted app', async () => {
    accountUrl.mockResolvedValue(null);
    const { container } = render(<LegalLinks />);
    await waitFor(() => expect(accountUrl).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
