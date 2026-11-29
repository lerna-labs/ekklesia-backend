import request from 'supertest';
import { buildApp } from '../test-support/adminApp.js';
import { securityHeaders } from '../helper/securityHeaders.js';

const app = buildApp((a) => {
  a.use(securityHeaders());
  a.get('/', (req, res) => res.send('ok'));
});

describe('Content-Security-Policy header', () => {
  it('allows the Cloudflare Web Analytics beacon script and leaves the rest of the policy unchanged', async () => {
    const res = await request(app).get('/');
    const policy = res.headers['content-security-policy'];
    const directives = Object.fromEntries(
      policy.split(';').map((d) => {
        const [name, ...values] = d.trim().split(/\s+/);
        return [name, values];
      }),
    );

    expect(directives).toEqual({
      'script-src': [
        "'self'",
        "'unsafe-inline'",
        'https://static.cloudflareinsights.com/beacon.min.js/',
      ],
      'img-src': ["'self'", 'data:', 'https:'],
      'default-src': ["'self'"],
      'base-uri': ["'self'"],
      'font-src': ["'self'", 'https:', 'data:'],
      'form-action': ["'self'"],
      'frame-ancestors': ["'self'"],
      'object-src': ["'none'"],
      'script-src-attr': ["'none'"],
      'style-src': ["'self'", 'https:', "'unsafe-inline'"],
      'upgrade-insecure-requests': [],
    });
  });
});
