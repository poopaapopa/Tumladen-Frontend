// A small deterministic React boundary for testing hooks against their real
// effects, state, refs and cleanup, without adding a DOM/test-renderer dependency.
export function createHookHarness() {
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];
  let renderHook;
  let dirty = false;
  let result;

  const sameDependencies = (before, after) => before && after
    && before.length === after.length
    && before.every((value, index) => Object.is(value, after[index]));

  const hooks = {
    useRef(initial) {
      const index = cursor++;
      slots[index] ??= { value: { current: initial } };
      return slots[index].value;
    },
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) {
        const slot = { value: typeof initial === 'function' ? initial() : initial };
        slot.set = (next) => {
          const value = typeof next === 'function' ? next(slot.value) : next;
          if (!Object.is(value, slot.value)) {
            slot.value = value;
            dirty = true;
          }
        };
        slots[index] = slot;
      }
      return [slots[index].value, slots[index].set];
    },
    useCallback(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !sameDependencies(slots[index].dependencies, dependencies)) {
        slots[index] = { value: callback, dependencies };
      }
      return slots[index].value;
    },
    useEffect(effect, dependencies) {
      const index = cursor++;
      const slot = slots[index] ??= {};
      if (!sameDependencies(slot.dependencies, dependencies)) {
        slot.dependencies = dependencies;
        pendingEffects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      }
    },
  };

  function render(nextRender = renderHook) {
    renderHook = nextRender;
    for (let renders = 0; renders < 25; renders += 1) {
      dirty = false;
      cursor = 0;
      pendingEffects = [];
      result = renderHook();
      for (const effect of pendingEffects) effect();
      if (!dirty) return result;
    }
    throw new Error('Hook did not settle within 25 renders');
  }

  async function flush() {
    for (let turn = 0; turn < 3; turn += 1) {
      await new Promise(setImmediate);
      if (dirty) render();
    }
  }

  return {
    hooks,
    render,
    flush,
    get result() { return result; },
    unmount() {
      for (const slot of slots) slot?.cleanup?.();
    },
  };
}
