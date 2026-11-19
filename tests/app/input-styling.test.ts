/**
 * Every text field must actually LOOK like a field.
 *
 * THE BUG THIS PINS
 * `app.css` styles inputs by explicit type — `input[type="text"]`, and so on. A CSS
 * attribute selector matches the ATTRIBUTE, not the DOM property, so an input
 * written as `<input value={x} />` with no `type` is treated as text by the browser
 * but matched by NONE of those rules. It renders with no border, no background and
 * no padding.
 *
 * That shipped: the "Add a mapping manually" fields looked like grey labels, and the
 * operator could not tell they were typeable. Nothing errored, nothing failed a
 * test, and the feature was simply unusable.
 *
 * Two independent guards, because either alone can be undone by a later edit:
 *   1. every `<input>` under app/src declares a `type`;
 *   2. app.css also styles `input:not([type])`, so an input that slips through
 *      still renders as a field.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const APP_SRC = fileURLToPath(new URL("../../app/src", import.meta.url));
const CSS = fileURLToPath(new URL("../../app/src/styles/app.css", import.meta.url));

function tsxFiles(dir = APP_SRC, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, found);
    else if (name.endsWith(".tsx")) found.push(p);
  }
  return found;
}

/** Each `<input ...>` element's attribute text, however it is wrapped. */
function inputTags(src: string): string[] {
  const out: string[] = [];
  const re = /<input\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    // Take up to the end of the tag. JSX attributes can span lines, and the
    // closing `/>` is the reliable terminator.
    const rest = src.slice(m.index);
    const end = rest.indexOf("/>");
    out.push(end === -1 ? rest.slice(0, 400) : rest.slice(0, end));
  }
  return out;
}

describe("every input declares a type", () => {
  const files = tsxFiles();

  it("finds the components to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((f) => [f.slice(APP_SRC.length + 1).replace(/\\/g, "/"), f]))(
    "%s",
    (label, file) => {
      const tags = inputTags(readFileSync(file as string, "utf8"));
      const untyped = tags.filter((t) => !/\btype\s*=/.test(t));
      expect(
        untyped.length,
        `${label}: ${untyped.length} <input> without a type. CSS matches the ` +
          `ATTRIBUTE, so such a field renders with no border and reads as a label.`
      ).toBe(0);
    }
  );
});

describe("app.css covers the field types the app uses", () => {
  const css = readFileSync(CSS, "utf8");

  it("styles inputs that have no explicit type, as a backstop", () => {
    expect(css).toContain("input:not([type])");
  });

  it("styles the typed fields the app actually renders", () => {
    // `email` and `password` are the login screen; omitting them left the sign-in
    // fields relying on a separate `.auth-card input` rule alone.
    for (const t of ["text", "search", "number", "email", "password"]) {
      expect(css, `input[type="${t}"] is not styled`).toContain(`input[type="${t}"]`);
    }
  });

  it("the shared rule gives a visible border", () => {
    // The whole point: a field must be distinguishable from static text.
    const block = css.slice(css.indexOf('input[type="search"]'));
    expect(block.slice(0, 600)).toMatch(/border:\s*1px solid/);
  });
});
