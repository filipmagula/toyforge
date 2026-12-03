import { z } from 'zod';

// Skip zod's runtime eval probe and JIT parsers. Under the production CSP (no 'unsafe-eval')
// the probe is reported as a violation even though it is caught; parsing speed is not a concern here.
z.config({ jitless: true });
