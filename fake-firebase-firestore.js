const fb = () => globalThis.__fb;
export const getFirestore = () => ({ fake: "db" });
export const doc = (db, col, id) => ({ col, id });
export const serverTimestamp = () => ({ __ts: true });
export async function getDoc(ref) {
  fb().counts.readAttempts += 1;
  if (fb().failures.read) throw Object.assign(new Error("fail"), { code: fb().failures.read });
  fb().counts.reads += 1; fb().counts.getDoc += 1;
  const data = fb().docs[ref.id];
  return { exists: () => Boolean(data), data: () => data };
}
export async function setDoc(ref, data) {
  fb().counts.setDocCalls += 1;
  if (fb().failures.write) throw Object.assign(new Error("fail"), { code: fb().failures.write });
  const prev = fb().docs[ref.id];
  if (prev && data.bestScore < prev.bestScore) throw Object.assign(new Error("denied"), { code: "permission-denied" });
  fb().counts.writes += 1;
  fb().docs[ref.id] = { displayName: data.displayName, bestScore: data.bestScore, isGuest: data.isGuest };
}
export const runTransaction = async () => { throw new Error("transaksi tidak boleh dipakai lagi"); };
