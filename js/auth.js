// Optional accounts through Supabase Auth. Guests never need any of this.
import { config } from './util.js';

let client = null;
let user = null;
const listeners = new Set();

function emit() { listeners.forEach(fn => { try { fn(user); } catch {} }); }

export function onAuth(fn) { listeners.add(fn); fn(user); return () => listeners.delete(fn); }
export const currentUser = () => user;

export function displayNameOf(u) {
  if (!u) return '';
  const meta = u.user_metadata || {};
  return String(meta.display_name || meta.full_name || meta.name || (u.email || '').split('@')[0] || '').slice(0, 24);
}

export async function initAuth(supabaseClient) {
  client = supabaseClient;
  if (!client?.auth) return;
  try {
    const { data } = await client.auth.getSession();
    user = data?.session?.user || null;
    emit();
  } catch {}
  client.auth.onAuthStateChange((_event, session) => {
    user = session?.user || null;
    emit();
  });
}

function redirectUrl() {
  const u = new URL(location.href);
  u.hash = '';
  return u.toString();
}

export async function signInWithEmail(email) {
  if (!client?.auth) throw new Error('Sign-in is not available right now.');
  const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectUrl() } });
  if (error) throw error;
}

export async function signInWithGoogle() {
  if (!client?.auth) throw new Error('Sign-in is not available right now.');
  const { error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectUrl() } });
  if (error) throw error;
}

export async function signOut() {
  try { await client?.auth?.signOut(); } catch {}
  user = null;
  emit();
}

export async function saveDisplayName(name) {
  if (!user || !client?.auth || displayNameOf(user) === name) return;
  try { await client.auth.updateUser({ data: { display_name: name } }); } catch {}
}

export const providers = () => (Array.isArray(config.authProviders) ? config.authProviders : ['email']);
