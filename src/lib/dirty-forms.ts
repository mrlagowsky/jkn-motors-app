/**
 * "Something was typed and not saved yet" (client-safe): a form gets
 * data-jkn-dirty on its first input and loses it when it is saved or reset.
 * The build watcher only reloads the page by itself when no form is dirty.
 * Search boxes (role="search") never count.
 */
const ATTR = "data-jkn-dirty";

export function markFormDirty(form: HTMLFormElement | null | undefined) {
  if (!form || form.getAttribute("role") === "search") return;
  form.setAttribute(ATTR, "1");
}

export function clearFormDirty(form: HTMLFormElement | null | undefined) {
  form?.removeAttribute(ATTR);
}

export function hasDirtyForm(root: ParentNode = document): boolean {
  return root.querySelector(`form[${ATTR}]`) !== null;
}
