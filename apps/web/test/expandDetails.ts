export function expandDetails(sections: string[]) {
  const stack = new DisposableStack();
  for (const section of sections) {
    const key = "scout:details:thread-details-" + section + "-heading";
    const old = localStorage.getItem(key);
    localStorage.setItem(key, "true");
    stack.defer(() => {
      if (old === null) localStorage.removeItem(key);
      else localStorage.setItem(key, old);
    });
  }
  return stack;
}
