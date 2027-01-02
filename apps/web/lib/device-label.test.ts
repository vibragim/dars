import { expect, it } from 'vitest';
import { deviceLabel } from './device-label';

it('называет браузер и систему понятными словами', () => {
  expect(
    deviceLabel(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 YaBrowser/26.1.0 Safari/537.36',
    ),
  ).toBe('Яндекс Браузер, Windows');
  expect(
    deviceLabel(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1',
    ),
  ).toBe('Safari, iPhone');
  expect(deviceLabel(null)).toBe('Неизвестное устройство');
  expect(deviceLabel('<script>')).toBe('Неизвестное устройство');
});
