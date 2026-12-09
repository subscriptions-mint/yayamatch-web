// Vercel function: YayaMatch's own login server. vercel.json sends /api/auth/* here (?route=…).
import { createAuth } from '../server/auth.mjs';

const auth = createAuth();

export default {
  fetch(request) {
    return auth.handle(request);
  },
};
