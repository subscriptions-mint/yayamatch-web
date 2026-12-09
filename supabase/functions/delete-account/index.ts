// Deletes the caller's YayaMatch account ("Delete my account" in the app).
// Removes their photo and voice files, then their login account (login_delete_account, migration 0008). The
// profile, card, checks, likes, passes, blocks, matches with their messages, hires, purchases and reports go with
// it (ON DELETE CASCADE), and so do their Google/Facebook links and sessions.
// The shared sample sign-ins can't be deleted.
import { SB_URL, SERVICE_KEY, cors, db, getUser, json, profileOf } from '../_shared/util.ts';

const admin = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };

/** Delete everything under <uid>/ in a storage bucket (uploads always go to the owner's own folder). */
async function removeFolder(bucket: 'photos' | 'voice', uid: string): Promise<void> {
  for (let round = 0; round < 10; round++) {
    const r = await fetch(`${SB_URL}/storage/v1/object/list/${bucket}`, {
      method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: uid, limit: 100, offset: 0 }),
    });
    if (!r.ok) throw new Error(`list ${bucket}: ${r.status} ${await r.text()}`);
    const items: { name: string; id: string | null }[] = await r.json();
    const files = (items ?? []).filter(x => x?.id && x.name).map(x => `${uid}/${x.name}`);
    if (!files.length) return;
    const d = await fetch(`${SB_URL}/storage/v1/object/${bucket}`, {
      method: 'DELETE', headers: { ...admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: files }),
    });
    if (!d.ok) throw new Error(`remove ${bucket}: ${d.status} ${await d.text()}`);
    if (files.length < 100) return;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const user = await getUser(req);
    if (!user) return json({ error: 'not signed in' }, 401);
    const profile = await profileOf(user.id);
    if (profile?.demo_login) return json({ error: 'the shared sample sign-ins cannot be deleted' }, 403);
    await removeFolder('photos', user.id);
    await removeFolder('voice', user.id);
    let gone = false;
    try {
      gone = (await db('rpc/login_delete_account', { method: 'POST', body: JSON.stringify({ p_account: user.id }) })) === true;
    } catch (e) {
      if (!/ 404 /.test(String(e))) throw e;
    }
    if (!gone) {
      // before migration 0008: the profile hangs off the Supabase Auth user
      const r = await fetch(`${SB_URL}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: admin });
      if (!r.ok) return json({ error: 'could not delete the account', detail: await r.text() }, 502);
    }
    return json({ deleted: true });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
