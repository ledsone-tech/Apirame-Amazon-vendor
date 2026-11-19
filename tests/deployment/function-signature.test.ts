/**
 * Vercel function signatures.
 *
 * THE BUG THIS PINS
 * On Vercel's Node runtime a DEFAULT export is the classic `(req, res) => void`
 * signature, and anything it RETURNS is ignored. A handler written as
 *
 *     export default async function handler(req: Request): Promise<Response>
 *
 * therefore never writes a reply. The request does not fail — it hangs, until the
 * 300-second runtime timeout. The first deployment did exactly that: every
 * /api/store call sat open and curl reported HTTP 000, while the build log showed
 * both functions compiled and healthy.
 *
 * Nothing local catches it. It type-checks, it bundles, the functions appear in the
 * deployment, and the only evidence is a runtime WARN in the platform log. So the
 * signature is asserted here instead.
 *
 * A named method export (`export async function POST`) opts into the Web fetch
 * signature, where the returned Response is the reply, and it gives method routing
 * for free — a GET gets 405 from the platform rather than reaching the handler.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const API_DIR = fileURLToPath(new URL("../../api", import.meta.url));

/** Every .ts file under api/, recursively. */
function apiFiles(dir = API_DIR, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) apiFiles(p, found);
    else if (name.endsWith(".ts")) found.push(p);
  }
  return found;
}

const FILES = apiFiles();
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/**
 * Source with comments removed.
 *
 * Needed because these files DOCUMENT the mistake they avoid — the phrase
 * "export default" appears in the comment explaining why it is not used. The first
 * version of this test matched that prose and failed on correct code, which is the
 * same class of error as the thing it is guarding against: asserting on text rather
 * than on meaning.
 *
 * Crude but adequate: no string literal in these files contains `//` or a block
 * comment opener.
 */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("api/ handlers use the fetch signature", () => {
  it("there is at least one function to check", () => {
    expect(FILES.length).toBeGreaterThan(0);
  });

  it.each(FILES.map((f) => [f.slice(API_DIR.length + 1).replace(/\\/g, "/"), f]))(
    "%s exports a named HTTP method and no default",
    (_label, file) => {
      const src = code(readFileSync(file as string, "utf8"));

      // A default export would silently swallow every Response this file builds.
      expect(
        /export\s+default/.test(src),
        "a default export is the (req, res) signature: a returned Response is " +
          "ignored and the request hangs until the 300s timeout"
      ).toBe(false);

      const exported = HTTP_METHODS.filter((m) =>
        new RegExp(`export\\s+(async\\s+)?function\\s+${m}\\s*\\(`).test(src)
      );
      expect(
        exported.length,
        `no named HTTP method export found; expected one of ${HTTP_METHODS.join(", ")}`
      ).toBeGreaterThan(0);
    }
  );

  it.each(FILES.map((f) => [f.slice(API_DIR.length + 1).replace(/\\/g, "/"), f]))(
    "%s returns a Response rather than writing to a res object",
    (_label, file) => {
      const src = code(readFileSync(file as string, "utf8"));
      // Mixing the two signatures is the other half of the same mistake.
      expect(/res\.(end|json|send|status)\s*\(/.test(src)).toBe(false);
      expect(/new Response\(/.test(src)).toBe(true);
    }
  );
});
