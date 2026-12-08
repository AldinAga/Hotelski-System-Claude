import { HousekeepingService } from './housekeeping.service';

function build(enabled: boolean) {
  const execute = jest.fn().mockResolvedValue({ rows: [{ day: '2026-11-02' }] });
  const isModuleEnabled = jest.fn().mockReturnValue(enabled);
  const service = new HousekeepingService(
    {} as never,
    () => new Date('2026-11-02T08:00:00Z'),
    {} as never,
    {} as never,
    { isModuleEnabled } as never,
  );
  return { service, tx: { execute } as never, execute, isModuleEnabled };
}

const input = { propertyId: 'p', stayId: 's', unitId: 'u' };

describe('HousekeepingService.onCheckOut', () => {
  it('does nothing without a licensed hotel.housekeeping', async () => {
    const { service, tx, execute, isModuleEnabled } = build(false);
    await service.onCheckOut(tx, input);
    expect(isModuleEnabled).toHaveBeenCalledWith('hotel.housekeeping');
    expect(execute).not.toHaveBeenCalled();
  });

  it('with the module: reads the business day, makes the unit dirty and inserts the task', async () => {
    const { service, tx, execute } = build(true);
    await service.onCheckOut(tx, input);
    expect(execute).toHaveBeenCalledTimes(3);
  });
});
