import { inspect, format } from 'node:util';
import { Logger as NestLogger } from '@nestjs/common';
import { Capability } from '../../src/common/sensitive/capability';
import { EmailAddress } from '../../src/common/sensitive/email-address';
import { RefreshToken } from '../../src/common/sensitive/refresh-token';
import { Secret } from '../../src/common/sensitive/secret';

/**
 * Every ordinary way a value reaches text must yield "[redacted]".
 * Each case is a route a real defect took somewhere.
 */
const RAW = 'hunter2-but-much-longer';

const kinds = [
  ['Secret', () => new Secret(RAW)],
  ['Capability', () => new Capability(RAW)],
  ['RefreshToken', () => new RefreshToken(RAW)],
  ['EmailAddress', () => new EmailAddress(RAW)],
] as const;

describe.each(kinds)('%s leaks nothing', (_name, make) => {
  it('through JSON.stringify, nested', () => {
    expect(JSON.stringify({ body: { value: make() } })).not.toContain(RAW);
  });

  it('through template interpolation and concatenation', () => {
    const v = make();
    expect(`${v}`).toBe('[redacted]');
    expect('x' + v).toBe('x[redacted]');
  });

  it('through util.inspect and util.format', () => {
    const v = make();
    expect(inspect({ v }, { depth: 10, showHidden: true })).not.toContain(RAW);
    expect(format('%s %o %O %j', v, v, v, v)).not.toContain(RAW);
  });

  it('through spreading and Object.entries', () => {
    const v = make();
    expect(JSON.stringify({ ...v })).not.toContain(RAW);
    expect(JSON.stringify(Object.entries(v))).not.toContain(RAW);
  });

  it('through console.log and the Nest logger', () => {
    const v = make();
    const written: string[] = [];
    const out = jest.spyOn(process.stdout, 'write').mockImplementation((c) => {
      written.push(String(c));
      return true;
    });
    const err = jest.spyOn(process.stderr, 'write').mockImplementation((c) => {
      written.push(String(c));
      return true;
    });
    // Jest replaces console with its own buffer; Node's console.log is util.format.
    const log = jest.spyOn(console, 'log').mockImplementation((...args) => {
      written.push(format(...args));
    });
    try {
      console.log(v, { v });
      const nest = new NestLogger('test');
      nest.log(v);
      nest.error({ v });
      nest.warn(`value ${v}`);
    } finally {
      log.mockRestore();
      out.mockRestore();
      err.mockRestore();
    }
    expect(written.join('')).not.toContain(RAW);
  });

  it('through an exception carrying the value', () => {
    const v = make();
    const e = new Error(`failed for ${v}`);
    (e as Error & { cause?: unknown }).cause = { v };
    expect(e.message).not.toContain(RAW);
    expect(inspect(e, { depth: 10 })).not.toContain(RAW);
  });

  it('and still yields the value on purpose', () => {
    expect(make().reveal()).toBe(RAW);
  });
});
