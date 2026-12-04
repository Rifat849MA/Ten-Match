const fb = () => globalThis.__fb;
export const getAuth = () => fb().auth;
export const onAuthStateChanged = (auth, cb) => { fb().authListeners.push(cb); setTimeout(() => cb(auth.currentUser), 0); return () => {}; };
export async function signInAnonymously(auth) {
  fb().counts.anonSignIns += 1;
  if (fb().failures.anon) throw Object.assign(new Error("too many"), { code: fb().failures.anon });
  auth.currentUser = { uid: `anon-${fb().counts.anonSignIns}`, isAnonymous: true, displayName: null, email: null };
  fb().authListeners.forEach((cb) => cb(auth.currentUser));
  return { user: auth.currentUser };
}
export async function signOut(auth) { auth.currentUser = null; fb().authListeners.forEach((cb) => cb(null)); }
export async function createUserWithEmailAndPassword(auth, email) { auth.currentUser = { uid: "reg-1", isAnonymous: false, displayName: null, email }; fb().authListeners.forEach((cb) => cb(auth.currentUser)); return { user: auth.currentUser }; }
export async function signInWithEmailAndPassword(auth, email) { auth.currentUser = { uid: "reg-1", isAnonymous: false, displayName: "Budi", email }; fb().authListeners.forEach((cb) => cb(auth.currentUser)); return { user: auth.currentUser }; }
export async function updateProfile(user, p) { Object.assign(user, p); }
