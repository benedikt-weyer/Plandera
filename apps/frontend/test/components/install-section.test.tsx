import { act, fireEvent, render, screen } from '@testing-library/react';

import { InstallSection } from '@/components/dashboard/settings/install-section';

jest.mock('@/utils/context/LanguageContext', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let standalone = false;
let userAgent = '';

beforeEach(() => {
  standalone = false;
  userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
  window.matchMedia = (() => ({ matches: standalone })) as never;
  jest.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => userAgent);
});

const steps = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

it('is hidden where the app cannot be installed and once it is', () => {
  const { container, unmount } = render(<InstallSection />);
  expect(container.innerHTML).toBe('');
  unmount();

  standalone = true;
  userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)';
  expect(render(<InstallSection />).container.innerHTML).toBe('');
});

it.each([
  ['ios', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)'],
  ['android', 'Mozilla/5.0 (Android 16; Mobile; rv:140.0) Firefox/140.0'],
])('explains the steps on %s', (way, agent) => {
  userAgent = agent;
  render(<InstallSection />);
  expect(steps()).toEqual([1, 2, 3].map((step) => `install.${way}.step${step}`));
});

it("opens the browser's own dialog where there is one, once per offer", () => {
  render(<InstallSection />);
  const prompt = jest.fn(async () => ({ outcome: 'dismissed' }));
  const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  act(() => void window.dispatchEvent(offer));
  expect(offer.defaultPrevented).toBe(true);

  fireEvent.click(screen.getByText('install.install'));
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('install.install')).toBeNull();
});
