import { describe, expect, it } from 'vitest';
import { evaluate, type OpsFacts } from './ops-check';

const healthy: OpsFacts = {
  dbSizeMb: 100,
  dbLimitMb: 5120,
  connections: 5,
  maxConnections: 25,
  stockMismatches: 0,
  diskFreeMb: 5000,
  diskTotalMb: 10000,
  filesMb: 3,
  newestBackupHours: 5,
};
const warnings = (f: Partial<OpsFacts>) =>
  evaluate({ ...healthy, ...f })
    .filter((x) => x.level === 'warn')
    .map((x) => x.text);

describe('ops check rules (B5)', () => {
  it('a healthy server has no warnings', () => expect(warnings({})).toEqual([]));
  it('warns at 80 % of the database limit', () => {
    expect(warnings({ dbSizeMb: 4095 })).toEqual([]);
    expect(warnings({ dbSizeMb: 4096 })[0]).toMatch(/^Database size/);
  });
  it('warns when connections reach 80 % of the maximum', () =>
    expect(warnings({ connections: 20 })[0]).toMatch(/connections 20 of 25/));
  it('warns on any stock mismatch', () =>
    expect(warnings({ stockMismatches: 1 })[0]).toMatch(/do not match/));
  it('warns under 15 % free disk, or when it cannot be read', () => {
    expect(warnings({ diskFreeMb: 1400 })[0]).toMatch(/^Disk free/);
    expect(warnings({ diskFreeMb: null })[0]).toMatch(/could not be read/);
  });
  it('warns on a backup older than 26 h or missing; silent when backups are made elsewhere', () => {
    expect(warnings({ newestBackupHours: 27 })[0]).toMatch(/27\.0 h old/);
    expect(warnings({ newestBackupHours: Infinity })[0]).toBe('No backup file found');
    expect(warnings({ newestBackupHours: null })).toEqual([]);
  });
});
