const listeners = new Set<(state: { isActive: boolean }) => Promise<void>>();
export const capacitorAppMock = {
  async addListener(_event: string, cb: (state: { isActive: boolean }) => Promise<void>) {
    listeners.add(cb);
    return { remove: async () => { listeners.delete(cb); } };
  },
  listenerCount: () => listeners.size,
  reset: () => listeners.clear(),
  emitState: (isActive: boolean) => Promise.all([...listeners].map(cb => cb({ isActive }))),
};
