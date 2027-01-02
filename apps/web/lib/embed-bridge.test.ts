import { describe, expect, it } from 'vitest';
import { parseRutube, parseYoutube } from './embed-bridge';

describe('события YouTube', () => {
  it('время и длительность из infoDelivery', () => {
    expect(
      parseYoutube(
        JSON.stringify({ event: 'infoDelivery', info: { currentTime: 12.5, duration: 1019 } }),
      ),
    ).toEqual([{ kind: 'time', currentTime: 12.5, duration: 1019 }]);
  });
  it('конец ролика из onStateChange и из playerState', () => {
    expect(parseYoutube(JSON.stringify({ event: 'onStateChange', info: 0 }))).toEqual([
      { kind: 'ended' },
    ]);
    expect(
      parseYoutube(JSON.stringify({ event: 'infoDelivery', info: { playerState: 0 } })),
    ).toEqual([{ kind: 'ended' }]);
  });
  it('мусор и чужие форматы игнорируются', () => {
    for (const data of [
      'не json',
      '{"event":"infoDelivery","info":{"currentTime":"10"}}',
      42,
      null,
      '[]',
    ]) {
      expect(parseYoutube(data)).toEqual([]);
    }
    expect(
      parseYoutube(JSON.stringify({ event: 'infoDelivery', info: { currentTime: -1 } })),
    ).toEqual([]);
  });
});

describe('события Rutube', () => {
  it('время, длительность, конец', () => {
    expect(parseRutube(JSON.stringify({ type: 'player:currentTime', data: { time: 30 } }))).toEqual(
      [{ kind: 'time', currentTime: 30 }],
    );
    expect(
      parseRutube(JSON.stringify({ type: 'player:durationChange', data: { duration: 600 } })),
    ).toEqual([{ kind: 'duration', duration: 600 }]);
    expect(parseRutube(JSON.stringify({ type: 'player:playComplete', data: {} }))).toEqual([
      { kind: 'ended' },
    ]);
  });
  it('неизвестные сообщения игнорируются', () => {
    expect(parseRutube(JSON.stringify({ type: 'player:ready' }))).toEqual([]);
    expect(parseRutube('x')).toEqual([]);
  });
});
