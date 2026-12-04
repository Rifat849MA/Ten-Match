if (globalThis.__failLoad) throw new Error("gagal memuat SDK (simulasi)");
export const initializeApp = () => ({ fake: true });
