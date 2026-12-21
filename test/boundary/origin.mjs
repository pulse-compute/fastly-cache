// Synthetic S3 transport and authority. Count raw host sends including failures.
import assert from 'node:assert/strict';

export function origin(o) {
  const url = 'https://objects.example.invalid/test-result/r1.txt';
  const body = o.value ?? 'Featured';
  let reads = 0, signing = 0, polls = 0;
  const samples = { dispatch: [], waits: [], authority: [], timeline: [] };
  return {
    samples,
    record(event, at, status) {
      samples.timeline.push({ event, at, status });
    },
    options: {
      configStore: 'pulse_config', config: { published: 'r1', capacity: o.saturated ? 'full' : 'open' },
      secretStore: 'pulse_secrets', secrets: { access: 'fixture', secret: 'fixture' },
      fixtures: { [url]: { status: 200, body, headers: [['content-length', String(Buffer.byteLength(body))]],
        sendStatus: o.sendFailure ? 1 : 0 } },
      onOutboundRequest(req) {
        assert.deepEqual([req.method, req.url, req.backend], ['GET', url, 'objects']);
        assert(req.headers.some(([name, value]) => name.toLowerCase() === 'authorization' && value.startsWith('AWS4-HMAC-SHA256 ')));
      }
    },
    attach({ imports, readUtf8, view }, now) {
      const config = imports.fastly_config_store;
      const get = config.get;
      config.get = (h, p, n, out, ...rest) => {
        const key = readUtf8(p,n);
        const result = get(h, p, n, out, ...rest);
        assert.equal(result, 0);
        if (key === 'capacity') samples.capacity = { at:now(), open:!o.saturated };
        if (key === 'published') {
          samples.authority.push(now());
          if (++reads === o.changeAt) view().setUint8(out+1, 50); // r1 to r2
        }
        return result;
      };
      const req = imports.fastly_http_req;
      const send = req.send_async;
      req.send_async = (...args) => {
        samples.dispatch.push(now());
        return send(...args);
      };
      const io = imports.fastly_async_io, select = io.select;
      io.select = (ptr,n,ticks,out) => {
        samples.waits.push(ticks);
        assert(ticks > 0 && ticks <= 200);
        return select(ptr,n,ticks,out);
      };
    },
    after(module, name) {
      if (module === 'fastly_http_req' && name === 'header_insert' && ++signing === 1) return o.sign ?? 0;
      if (module === 'fastly_http_req' && name === 'pending_req_poll_v2' && ++polls === 1) return o.poll ?? 0;
      if (module === 'fastly_http_resp' && name === 'close') return o.close ?? 0;
      if (module === 'fastly_http_body' && name === 'read' && polls) return o.read ?? 0;
      return 0;
    },
    observe(result, events) {
      assert.equal(samples.dispatch.length, events.filter(e => e === 'fetch').length);
      assert(samples.dispatch.length <= 1);
      assert.equal(result.trace.filter(e => e.name === 'send_downstream').length, 1);
    }
  };
}
