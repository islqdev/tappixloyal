// Only identical top-level declarations are removable without resolving media,
// layers, selector specificity, browser fallbacks or shorthand expansion.
export function removeExactDuplicates(roots) {
  const seen = new Set();
  let removed = 0;
  for (const root of [...roots].reverse()) {
    for (const rule of [...root.nodes].reverse()) {
      if (rule.type !== 'rule' || rule.nodes.some(node => !['decl', 'comment'].includes(node.type))) continue;
      const hasBackground = rule.nodes.some(node => node.type === 'decl' && ['background', 'background-color'].includes(node.prop));
      for (const declaration of [...rule.nodes].reverse()) {
        if (declaration.type !== 'decl') continue;
        const key = JSON.stringify([rule.selector, declaration.prop, declaration.value, !!declaration.important]);
        if (seen.has(key) && !(declaration.prop === 'color' && hasBackground)) {
          declaration.remove();
          removed++;
        } else {
          seen.add(key);
        }
      }
      if (!rule.nodes.length) rule.remove();
    }
  }
  return removed;
}
