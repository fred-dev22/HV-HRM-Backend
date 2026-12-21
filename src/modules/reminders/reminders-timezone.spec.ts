import { currentHourIn, todayDateOnly } from './reminders.util';

describe('rappels : date et heure dans le fuseau de l entreprise', () => {
  // 21/12/2026 23:30 UTC : deja le 22 a Madagascar (UTC+3), encore le 21 a New York.
  const now = new Date('2026-12-21T23:30:00Z');

  it('donne le jour calendaire du fuseau choisi', () => {
    expect(todayDateOnly('Indian/Antananarivo', now).toISOString().slice(0, 10)).toBe('2026-12-22');
    expect(todayDateOnly('America/New_York', now).toISOString().slice(0, 10)).toBe('2026-12-21');
    expect(todayDateOnly('UTC', now).toISOString().slice(0, 10)).toBe('2026-12-21');
  });

  it('donne l heure murale du fuseau choisi', () => {
    expect(currentHourIn('Indian/Antananarivo', now)).toBe(2);
    expect(currentHourIn('UTC', now)).toBe(23);
    expect(currentHourIn('America/New_York', now)).toBe(18);
  });
});
