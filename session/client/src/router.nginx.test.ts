// nginx answers 404 to an address it does not know, so every route `matchRoute` has must be in
// one of nginx.conf's page locations. A new route name fails the typecheck here until it has an
// address, and that address fails the test until nginx.conf serves it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchRoute, type Route } from './router';

const ADDRESSES: Record<Route['name'], string[]> = {
  home: ['/'],
  campaign: ['/campaign/x', '/campaign/x/'],
  host: ['/host', '/host/'],
  join: ['/join', '/join/', '/join/ABC234', '/join/ABC234/', '/join/not-a-code'],
  table: ['/table', '/table/'],
  replay: ['/replay/x', '/replay/x/'],
  watch: ['/watch/x', '/watch/x/'],
};

const conf = readFileSync(resolve(process.cwd(), 'nginx.conf'), 'utf8');
/** The locations that answer with the app page: `= /exact` or `~ "regex"`. */
const pages = [...conf.matchAll(/location (=|~) "?([^\s"]+)"? \{([^}]*)\}/g)]
  .filter(([, , , body]) => body!.includes('try_files /index.html =404;'))
  .map(([, how, address]) => (how === '=' ? (path: string) => path === address : (path: string) => new RegExp(address!).test(path)));
const served = (path: string): boolean => pages.some((matches) => matches(path));

describe("nginx.conf's page locations", () => {
  it.each(Object.entries(ADDRESSES))('serve the %s route', (name, paths) => {
    for (const path of paths) {
      expect(matchRoute(path).name).toBe(name);
      expect(served(path), path).toBe(true);
    }
  });

  it('serve nothing that is not a route', () => {
    for (const path of ['/zz-not-a-page', '/llms.txt', '/joined', '/host/x', '/watch', '/join/a/b']) expect(served(path), path).toBe(false);
  });
});
