/*
 * Tag Inspector — safe JSON tree renderer.
 * DOM APIs only (createElement/textContent) — no HTML string interpolation.
 */
export const JSONTree = {
  /**
   * Build a <details>-based tree node for any JSON-ish value.
   * `label` is shown as the summary of the root node.
   */
  node(value, label) {
    const isObj = value !== null && typeof value === "object";
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    if (label !== undefined) {
      const lbl = document.createElement("span");
      lbl.className = "json-key";
      lbl.textContent = String(label) + ": ";
      summary.appendChild(lbl);
    }
    summary.appendChild(textNode(value));
    details.appendChild(summary);
    if (isObj) {
      const childWrap = document.createElement("div");
      childWrap.className = "json-tree";
      const keys = Array.isArray(value)
        ? value.map((v, i) => [i, value[i]])
        : Object.keys(value).map((k) => [k, value[k]]);
      keys.forEach(([k, v]) => {
        childWrap.appendChild(JSONTree.node(v, k));
      });
      details.appendChild(childWrap);
    }
    return details;
  }
};

function textNode(value) {
  const span = document.createElement("span");
  if (value === null || value === undefined) {
    span.className = "json-null";
    span.textContent = value === undefined ? "undefined" : "null";
  } else if (typeof value === "string") {
    span.className = "json-string";
    span.textContent = '"' + value + '"';
  } else if (typeof value === "number") {
    span.className = "json-number";
    span.textContent = String(value);
  } else if (typeof value === "boolean") {
    span.className = "json-boolean";
    span.textContent = String(value);
  } else if (typeof value === "object") {
    span.textContent = Array.isArray(value) ? "Array(" + value.length + ")" : "Object";
  } else {
    span.textContent = String(value);
  }
  return span;
}
