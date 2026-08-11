import { useState } from "react";

export function useHistory<T>(initial: T) {
  const [stack, setStack] = useState<T[]>([initial]);
  const [index, setIndex] = useState(0);

  const set = (next: T) => {
    setStack([...stack.slice(0, index + 1), next]);
    setIndex(index + 1);
  };
  const undo = () => { if (index > 0) setIndex(index - 1); };
  const redo = () => { if (index < stack.length - 1) setIndex(index + 1); };

  return {
    value: stack[index],
    set, undo, redo,
    canUndo: index > 0,
    canRedo: index < stack.length - 1,
  };
}