import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import App from './App';

const rec = vi.hoisted(() => ({
  checkForRecovery: vi.fn().mockResolvedValue(true),
  recoverRecording: vi.fn(), isRecording: false,
}));
vi.mock('./contexts/RecordingContext', () => ({ useRecording: () => rec }));
vi.mock('./platform', () => ({
  usePlatform: () => ({ isNative: true }), useAndroidBackButton: vi.fn(), initNativeApp: vi.fn(),
}));
vi.mock('./i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./features/track/TrackView', () => ({ TrackView: () => null }));
vi.mock('./components/HamburgerMenu', () => ({ HamburgerMenu: () => null }));
vi.mock('./components/TabNavigation', () => ({ TabNavigation: () => null }));

it('keeps recovery actionable until successful and runs boot only once', async () => {
  rec.recoverRecording.mockResolvedValueOnce({ status: 'failed' }).mockResolvedValueOnce({ status: 'resumed' });
  const view = render(<App />);
  fireEvent.click(await screen.findByText('recovery.resume'));
  expect(await screen.findByText('recovery.resumeFailed')).toBeVisible();
  view.rerender(<App />);
  expect(rec.checkForRecovery).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('recovery.resume'));
  await waitFor(() => expect(screen.queryByText('recovery.resume')).toBeNull());
});
