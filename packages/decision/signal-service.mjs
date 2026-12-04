import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadRecordedMarkets } from './recorded-market.mjs';
import { evaluateSignals } from './market-signals.mjs';

export function serveSignals(markets) {
  return createServer((request, response) => {
    let status = 200;
    let data;
    const url = URL.parse(request.url, 'http://localhost');
    if (!url) {
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      response.end('{"error":"Invalid request URL"}\n');
      return;
    }
    const event = url.searchParams.get('event');
    const decisionTime = url.searchParams.get('at') ?? '';
    const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(decisionTime) ? Date.parse(decisionTime) : NaN;
    if (request.method !== 'GET') {
      status = 405;
      data = { error: 'Use GET' };
      response.setHeader('allow', 'GET');
    } else if (url.pathname !== '/signals' || !Object.hasOwn(markets, event)) {
      status = 404;
      data = { error: 'Unknown signal route or market' };
    } else if (!Number.isFinite(at) || new Date(at).toISOString() !== decisionTime.replace('Z', '.000Z')) {
      status = 400;
      data = { error: 'Pass at as an ISO UTC timestamp with seconds' };
    } else {
      const { reference } = markets[event];
      if (at < reference[0].at || at > reference.at(-1).at) {
        status = 422;
        data = { error: 'Timestamp falls outside the recorded market' };
      } else {
        data = { event, ...evaluateSignals(markets[event], at) };
      }
    }
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify(data) + '\n');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dataFolder, port = '4028'] = process.argv;
  if (!dataFolder || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Usage: node signal-service.mjs <recorded data folder> [port]');
  }
  const host = process.env.MAKERMIND_SIGNAL_HOST ?? '127.0.0.1';
  serveSignals(loadRecordedMarkets(dataFolder)).listen(Number(port), host, () => {
    console.log(`Historical market signals on http://${host}:${port}/signals`);
  });
}
