import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
mockWindows('tidepool');
mockIPC(() => null);
void import('./exhibits');
