import { LeaveRequestService } from './leave-request.service';

// Retour client du 30/11 : un vendredi ferie qui coupe un conge ne doit pas faire
// disparaitre le week-end du decompte (employe local).
describe('Decompte des conges : vendredi ferie et week-end', () => {
  const week = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function count(
    start: string,
    end: string,
    holidays: string[],
    options: { expat?: boolean; startPeriod?: string; endPeriod?: string } = {},
  ): Promise<number> {
    const prisma = {
      holiday: {
        findMany: jest.fn().mockResolvedValue(
          holidays.map((d) => ({ Date: new Date(d), IsRecurring: false, HolidayType: 'National' })),
        ),
      },
    };
    const service = new LeaveRequestService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    const internal = service as unknown as Record<string, (...args: unknown[]) => Promise<number>>;
    Object.assign(internal, {
      resolveApplicableCalendar: jest.fn().mockResolvedValue({
        workDays: week.map((day, i) => ({ DayOfWeek: day, IsEnabled: i >= 1 && i <= 5 })),
      }),
      collectAncestorUnitIds: jest.fn().mockResolvedValue([]),
    });
    return internal.computeWorkingDays(
      new Date(start), new Date(end), 'unit', null,
      options.expat ?? false, options.startPeriod ?? 'full', options.endPeriod ?? 'full', false,
    );
  }

  const noel = ['2026-12-25'];

  it('compte le week-end quand le conge se poursuit apres le vendredi ferie', async () => {
    await expect(count('2026-12-21', '2026-12-31', noel)).resolves.toBe(10);
    await expect(count('2026-12-28', '2027-01-08', ['2027-01-01'])).resolves.toBe(13);
    await expect(count('2026-12-24', '2026-12-28', noel)).resolves.toBe(4);
  });

  it('ne le compte pas quand le conge s\'arrete avant la reprise', async () => {
    await expect(count('2026-12-21', '2026-12-24', noel)).resolves.toBe(4);
    await expect(count('2026-12-21', '2026-12-25', noel)).resolves.toBe(4);
    await expect(count('2026-12-21', '2026-12-27', noel)).resolves.toBe(4);
  });

  it('ne le compte pas quand le conge commence le vendredi ferie', async () => {
    await expect(count('2026-12-25', '2026-12-31', noel)).resolves.toBe(4);
  });

  it('une demi-journee de presence la veille protege le week-end', async () => {
    await expect(count('2026-12-24', '2026-12-28', noel, { startPeriod: 'pm' })).resolves.toBe(1.5);
  });

  it('une reprise a mi-journee compte le week-end', async () => {
    await expect(count('2026-12-24', '2026-12-28', noel, { endPeriod: 'am' })).resolves.toBe(3.5);
  });

  it('jeudi et vendredi feries : le mercredi pris suffit', async () => {
    await expect(count('2026-12-21', '2026-12-31', ['2026-12-24', '2026-12-25'])).resolves.toBe(9);
  });

  it('semaine entierement feriee : chaque week-end une seule fois', async () => {
    const holidays = ['2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'];
    await expect(count('2026-12-24', '2027-01-04', holidays)).resolves.toBe(6);
  });

  it('expatrie : jamais de week-end', async () => {
    await expect(count('2026-12-21', '2026-12-31', noel, { expat: true })).resolves.toBe(8);
  });

  it('vendredi travaille : comportement inchange', async () => {
    await expect(count('2026-12-14', '2026-12-22', noel)).resolves.toBe(9);
    await expect(count('2026-12-18', '2026-12-18', noel)).resolves.toBe(3);
    await expect(count('2026-12-21', '2026-12-31', [])).resolves.toBe(11);
  });
});
